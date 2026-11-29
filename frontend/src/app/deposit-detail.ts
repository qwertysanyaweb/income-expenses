import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { Api, Calculation, CalculationUnit, Card, Deposit, TopUp, errorMessage } from './api';
import { Empty, ListData, Modal, Pagination, dateLabel, localDate, money } from './ui';

@Component({
  imports: [FormsModule, RouterLink, LucideAngularModule, Empty, Modal, Pagination],
  templateUrl: './deposit-detail.html',
})
export class DepositDetail {
  private readonly api = inject(Api);
  private readonly path = '/deposits/' + encodeURIComponent(inject(ActivatedRoute).snapshot.paramMap.get('id') ?? '');
  readonly topUps = new ListData<TopUp>(this.api, this.path + '/top-ups');
  readonly cards = signal<Card[]>([]);
  readonly cardsLoading = signal(false);
  readonly cardsError = signal('');
  readonly deposit = signal<Deposit | null>(null);
  readonly calculation = signal<Calculation | null>(null);
  readonly loadError = signal('');
  readonly calcError = signal('');
  readonly actionError = signal('');
  readonly calculating = signal(false);
  readonly busy = signal(false);
  readonly filtersOpen = signal(false);
  readonly modal = signal<'add' | 'delete' | null>(null);
  readonly selected = signal<TopUp | null>(null);
  readonly money = money;
  readonly dateLabel = dateLabel;
  period = { unit: 'PERIOD' as CalculationUnit, from: '', to: '' };
  filters = this.defaultFilters();
  addition = { amount: null as number | null, occurredOn: '', cardId: '' };

  constructor() {
    void this.load();
  }

  async load() {
    this.loadError.set('');
    try {
      const deposit = await this.api.get<Deposit>(this.path);
      this.period = { unit: 'PERIOD', from: deposit.startsOn, to: deposit.endsOn };
      this.deposit.set(deposit);
      await Promise.all([this.calculate(), ...(deposit.kind === 'REPLENISHABLE' ? [this.loadTopUps()] : [])]);
    } catch (error) {
      this.loadError.set(errorMessage(error));
    }
  }

  async calculate() {
    if (this.calculating()) return;
    this.calcError.set('');
    this.calculating.set(true);
    try {
      const { unit, from, to } = this.period;
      this.calculation.set(await this.api.get<Calculation>(this.path + '/calculation', {
        unit, from, to: unit === 'PERIOD' ? to : undefined
      }));
    } catch (error) {
      this.calcError.set(errorMessage(error));
      this.calculation.set(null);
    } finally {
      this.calculating.set(false);
    }
  }

  loadTopUps(page = 0) {
    return this.topUps.load(this.filters, page);
  }

  reset() {
    this.filters = this.defaultFilters();
    void this.loadTopUps();
  }

  open(mode: 'add' | 'delete', topUp: TopUp | null = null) {
    const deposit = this.deposit();
    if (!deposit) return;
    const today = localDate();
    this.addition = { amount: null, occurredOn: today >= deposit.startsOn && today < deposit.endsOn ? today : deposit.startsOn, cardId: '' };
    this.selected.set(topUp);
    this.actionError.set('');
    this.modal.set(mode);
    if (mode === 'add') void this.loadCards();
  }

  async loadCards() {
    const deposit = this.deposit();
    if (!deposit || this.cardsLoading()) return;
    this.cardsLoading.set(true);
    this.cardsError.set('');
    try {
      this.cards.set(await this.api.all<Card>('/cards', { currency: deposit.currency }));
    } catch (error) {
      this.cardsError.set(errorMessage(error));
    } finally {
      this.cardsLoading.set(false);
    }
  }

  fundingCard() {
    return this.cards().find(card => card.id === this.addition.cardId);
  }

  async add() {
    const deposit = this.deposit();
    if (!deposit || this.addition.amount === null) return;
    if (this.addition.occurredOn >= deposit.endsOn) {
      this.actionError.set('Дата пополнения должна быть раньше даты окончания вклада.');
      return;
    }
    const card = this.fundingCard();
    if (!card || this.addition.amount > card.balance) {
      this.actionError.set('Выберите карту с достаточным остатком.');
      return;
    }
    await this.changeTopUps(() => this.api.write('POST', this.path + '/top-ups', this.addition));
  }

  async remove() {
    const item = this.selected();
    if (item) await this.changeTopUps(() => this.api.write('DELETE', this.path + '/top-ups/' + item.id));
  }

  private async changeTopUps(action: () => Promise<unknown>) {
    if (this.busy()) return;
    this.actionError.set('');
    this.busy.set(true);
    try {
      await action();
      this.modal.set(null);
      await Promise.all([this.loadTopUps(this.topUps.data().page), this.calculate()]);
    } catch (error) {
      this.actionError.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  private defaultFilters() {
    return { from: '', to: '', minAmount: null as number | null, maxAmount: null as number | null,
      sort: 'occurredOn', direction: 'desc' };
  }
}
