import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { Api, Card, Deposit, DepositKind, errorMessage } from './api';
import { Empty, ListData, Modal, Pagination, dateLabel, localDate, money } from './ui';

interface DepositForm {
  name: string; kind: DepositKind; principal: number | null; currency: string; annualRate: number | null;
  startsOn: string; endsOn: string; termUnit: 'DAY' | 'MONTH' | 'PERIOD' | 'INDEFINITE'; termLength: number | null; cardId: string;
}

@Component({
  imports: [FormsModule, RouterLink, LucideAngularModule, Empty, Modal, Pagination],
  templateUrl: './deposits.html',
})
export class Deposits {
  private readonly api = inject(Api);
  readonly list = new ListData<Deposit>(this.api, '/deposits', 9);
  readonly modal = signal<'form' | 'delete' | null>(null);
  readonly selected = signal<Deposit | null>(null);
  readonly error = signal('');
  readonly busy = signal(false);
  readonly filtersOpen = signal(false);
  readonly cards = signal<Card[]>([]);
  readonly cardsError = signal('');
  readonly money = money;
  readonly dateLabel = dateLabel;
  filters = this.defaultFilters();
  form = this.defaultForm();

  constructor() {
    void this.load();
  }

  load(page = 0) {
    return this.list.load({ ...this.filters, currency: this.filters.currency.trim().toUpperCase() }, page);
  }

  reset() {
    this.filters = this.defaultFilters();
    void this.load();
  }

  open(mode: 'form' | 'delete', deposit: Deposit | null = null) {
    this.selected.set(deposit);
    this.form = deposit ? { ...deposit, endsOn: deposit.endsOn ?? '', termUnit: deposit.endsOn ? 'PERIOD' : 'INDEFINITE', termLength: null, cardId: '' } : this.defaultForm();
    this.error.set('');
    this.modal.set(mode);
    if (mode === 'form' && !deposit) void this.loadCards();
  }

  async loadCards() {
    this.cardsError.set('');
    try {
      this.cards.set(await this.api.all<Card>('/cards'));
    } catch (error) {
      this.cardsError.set(errorMessage(error));
    }
  }

  fundingCard() {
    return this.cards().find(card => card.id === this.form.cardId);
  }

  chooseCard(id: string) {
    this.form.cardId = id;
    const card = this.fundingCard();
    if (card) this.form.currency = card.currency;
  }

  async save() {
    const { name, kind, principal, currency, annualRate, startsOn, endsOn, termUnit, termLength } = this.form;
    if (!name.trim()) {
      this.error.set('Введите название вклада.');
      return;
    }
    if (termUnit === 'PERIOD' && endsOn <= startsOn) {
      this.error.set('Дата окончания должна быть позже даты открытия.');
      return;
    }
    const card = this.fundingCard();
    if (card && principal !== null && principal > card.balance) {
      this.error.set('На карте недостаточно средств.');
      return;
    }
    const terms = termUnit === 'INDEFINITE' ? { indefinite: true }
      : termUnit === 'PERIOD' ? { endsOn } : { termUnit, termLength };
    const data = { name: name.trim(), kind: termUnit === 'INDEFINITE' ? 'REPLENISHABLE' : kind, principal, currency: currency.toUpperCase(), annualRate, startsOn, cardId: this.form.cardId || null, ...terms };
    const deposit = this.selected();
    await this.mutate(() => this.api.write(deposit ? 'PUT' : 'POST', deposit ? '/deposits/' + deposit.id : '/deposits', data));
  }

  async remove() {
    const deposit = this.selected();
    if (deposit) await this.mutate(() => this.api.write('DELETE', '/deposits/' + deposit.id));
  }

  private async mutate(action: () => Promise<unknown>) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await action();
      this.modal.set(null);
      await this.load(this.list.data().page);
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  private defaultFilters() {
    return { kind: '', currency: '', activeFrom: '', activeTo: '', minAnnualRate: null as number | null,
      maxAnnualRate: null as number | null, sort: 'startsOn', direction: 'desc' };
  }

  private defaultForm(): DepositForm {
    return { name: '', kind: 'FIXED', principal: null, currency: 'UZS', annualRate: null, startsOn: localDate(),
      endsOn: '', termUnit: 'MONTH', termLength: 12, cardId: '' };
  }
}
