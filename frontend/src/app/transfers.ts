import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { Api, Card, Transfer, TransferKind, errorMessage } from './api';
import { Empty, ListData, Modal, Pagination, dateLabel, localDate, money } from './ui';

@Component({
  imports: [FormsModule, RouterLink, LucideAngularModule, Empty, Modal, Pagination],
  templateUrl: './transfers.html',
})
export class Transfers {
  private readonly api = inject(Api);
  readonly list = new ListData<Transfer>(this.api, '/transfers');
  readonly cards = signal<Card[]>([]);
  readonly cardsError = signal('');
  readonly modal = signal<'form' | 'delete' | null>(null);
  readonly selected = signal<Transfer | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly money = money;
  readonly dateLabel = dateLabel;
  readonly names: Record<TransferKind, string> = {
    INTERNAL: 'Между своими картами', OUTGOING: 'Другому человеку', INCOMING: 'От другого человека'
  };
  filters = { kind: '', currency: '', sort: 'occurredOn', direction: 'desc' };
  form = this.blankForm();

  constructor() {
    void this.load();
  }

  load(page = 0) {
    return this.list.load({ ...this.filters, currency: this.filters.currency.toUpperCase() }, page);
  }

  open() {
    this.form = this.blankForm();
    this.form.id = crypto.randomUUID();
    this.error.set('');
    this.modal.set('form');
    void this.loadCards();
  }

  async loadCards() {
    this.cardsError.set('');
    try {
      this.cards.set(await this.api.all<Card>('/cards', { frozen: 'false' }));
    } catch (error) {
      this.cardsError.set(errorMessage(error));
    }
  }

  changeKind(kind: TransferKind) {
    this.form.kind = kind;
    this.form.fromCardId = '';
    this.form.toCardId = '';
  }

  chooseSource(id: string) {
    this.form.fromCardId = id;
    this.form.toCardId = '';
  }

  findCard(id: string) {
    return this.cards().find(card => card.id === id);
  }

  destinations() {
    const source = this.findCard(this.form.fromCardId);
    return this.cards().filter(card => !source || (card.id !== source.id && card.currency === source.currency));
  }

  get currency() {
    return this.findCard(this.form.fromCardId || this.form.toCardId)?.currency || '';
  }

  get fee() {
    const amountInCents = Math.round((this.form.amount ?? 0) * 100);
    const rate = Math.round((this.form.feePercent ?? 0) * 10_000);
    if (!Number.isSafeInteger(amountInCents) || !Number.isSafeInteger(rate)) return 0;
    return Number((BigInt(amountInCents) * BigInt(rate) + 500_000n) / 1_000_000n) / 100;
  }

  async create() {
    if (!this.currency || !this.form.amount || this.form.feePercent === null) return;
    if (this.form.kind !== 'INTERNAL' && !this.form.counterparty.trim()) {
      this.error.set('Укажите имя или подпись второй стороны.');
      return;
    }
    const source = this.findCard(this.form.fromCardId);
    if (source && Math.round(this.form.amount * 100) + Math.round(this.fee * 100) > Math.round(source.balance * 100)) {
      this.error.set('На карте недостаточно средств с учётом комиссии.');
      return;
    }
    await this.mutate(() => this.api.write('POST', '/transfers', {
      ...this.form, currency: this.currency, fromCardId: this.form.fromCardId || null,
      toCardId: this.form.toCardId || null,
      counterparty: this.form.kind === 'INTERNAL' ? null : this.form.counterparty.trim()
    }));
  }

  openDelete(transfer: Transfer) {
    this.selected.set(transfer);
    this.error.set('');
    this.modal.set('delete');
  }

  async remove() {
    const transfer = this.selected();
    if (transfer) await this.mutate(() => this.api.write('DELETE', '/transfers/' + transfer.id));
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

  private blankForm() {
    return {
      id: '', kind: 'INTERNAL' as TransferKind, fromCardId: '', toCardId: '', counterparty: '',
      amount: null as number | null, feePercent: 0 as number | null, occurredOn: localDate()
    };
  }
}
