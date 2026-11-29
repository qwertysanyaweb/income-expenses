import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { Api, Calculation, CalculationUnit, Card, Deposit, DepositBalance, DepositMonth, DepositMovement, DepositMovementKind, TopUp, errorMessage } from './api';
import { Empty, ListData, Modal, Pagination, dateLabel, localDate, money } from './ui';

@Component({
  imports: [FormsModule, RouterLink, LucideAngularModule, Empty, Modal, Pagination],
  templateUrl: './deposit-detail.html',
})
export class DepositDetail {
  private readonly api = inject(Api);
  private readonly path = '/deposits/' + encodeURIComponent(inject(ActivatedRoute).snapshot.paramMap.get('id') ?? '');
  readonly movements = new ListData<DepositMovement>(this.api, this.path + '/movements');
  readonly balance = signal<DepositBalance | null>(null);
  readonly balanceError = signal('');
  readonly months = signal<DepositMonth[]>([]);
  readonly monthsLoading = signal(false);
  readonly monthsError = signal('');
  private monthRequest = 0;
  monthLimit = 12;
  throughMonth = '';
  readonly selectedMovement = signal<DepositMovement | null>(null);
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
  readonly modal = signal<'add' | 'delete' | 'withdraw' | 'interest' | 'deleteMovement' | null>(null);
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
      const today = localDate();
      const start = new Date(deposit.startsOn + 'T12:00:00');
      start.setDate(start.getDate() + 1);
      this.period = { unit: 'PERIOD', from: deposit.startsOn,
        to: deposit.endsOn ?? (today > deposit.startsOn ? today : localDate(start)) };
      this.deposit.set(deposit);
      await Promise.all([this.calculate(), this.loadBalance(), this.loadMonths(), this.movements.load({}), ...(deposit.kind === 'REPLENISHABLE' ? [this.loadTopUps()] : [])]);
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

  async loadMonths() {
    const request = ++this.monthRequest;
    this.monthsError.set('');
    this.monthsLoading.set(true);
    try {
      const months = await this.api.get<DepositMonth[]>(this.path + '/monthly', {
        months: this.monthLimit, through: this.throughMonth ? this.throughMonth + '-01' : undefined
      });
      if (request === this.monthRequest) this.months.set(months);
    } catch (error) {
      if (request === this.monthRequest) this.monthsError.set(errorMessage(error));
    } finally {
      if (request === this.monthRequest) this.monthsLoading.set(false);
    }
  }

  signedMoney(amount: number, currency: string) {
    return (amount > 0 ? '+' : '') + money(amount, currency);
  }

  async loadBalance() {
    this.balanceError.set('');
    try {
      this.balance.set(await this.api.get<DepositBalance>(this.path + '/balance'));
    } catch (error) {
      this.balanceError.set(errorMessage(error));
    }
  }

  loadTopUps(page = 0) {
    return this.topUps.load(this.filters, page);
  }

  reset() {
    this.filters = this.defaultFilters();
    void this.loadTopUps();
  }

  open(mode: 'add' | 'delete' | 'withdraw' | 'interest', topUp: TopUp | null = null) {
    const deposit = this.deposit();
    if (!deposit) return;
    const today = localDate();
    this.addition = { amount: null, occurredOn: today < deposit.startsOn ? deposit.startsOn : deposit.endsOn && today >= deposit.endsOn
      ? (mode === 'interest' ? deposit.endsOn : deposit.startsOn) : today, cardId: '' };
    this.selected.set(topUp);
    this.actionError.set('');
    this.modal.set(mode);
    if (mode !== 'delete') void this.loadCards();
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
    if (deposit.endsOn && this.addition.occurredOn >= deposit.endsOn) {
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

  async recordMovement(kind: DepositMovementKind) {
    if (!this.fundingCard() || !this.addition.amount) return;
    await this.changeTopUps(() => this.api.write('POST', this.path + '/movements', { ...this.addition, kind }));
  }

  openMovementDelete(item: DepositMovement) {
    this.selectedMovement.set(item);
    this.actionError.set('');
    this.modal.set('deleteMovement');
  }

  async removeMovement() {
    const item = this.selectedMovement();
    if (item) await this.changeTopUps(() => this.api.write('DELETE', this.path + '/movements/' + item.id));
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
      await Promise.all([this.loadTopUps(this.topUps.data().page), this.calculate(), this.loadBalance(), this.loadMonths(),
        this.movements.load({}, this.movements.data().page)]);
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
