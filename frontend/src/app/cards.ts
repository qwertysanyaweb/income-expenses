import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { Api, Card, CardAdjustment, errorMessage } from './api';
import { CardAlerts, expiryLabel, monthEnd } from './card-alerts';
import { isNative } from './mobile';
import { Empty, ListData, Modal, Pagination, money } from './ui';

@Component({
  imports: [FormsModule, RouterLink, LucideAngularModule, Empty, Modal, Pagination],
  templateUrl: './cards.html',
})
export class Cards {
  private readonly api = inject(Api);
  readonly list = new ListData<Card>(this.api, '/cards', 9);
  readonly selected = signal<Card | null>(null);
  readonly modal = signal<'create' | 'adjust' | 'history' | 'delete' | 'expiry' | 'status' | null>(null);
  readonly history = signal<ListData<CardAdjustment> | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly alerts = inject(CardAlerts);
  readonly native = isNative;
  readonly expiryLabel = expiryLabel;
  readonly money = money;
  readonly dateTime = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' });
  filters = { currency: '', sort: 'name', direction: 'asc', frozen: '' };
  card = { name: '', currency: 'UZS', initialBalance: 0 as number | null, expiryMonth: '' };
  adjustment = { id: '', amount: null as number | null, note: '' };

  constructor() {
    void this.load();
  }

  load(page = 0) {
    return this.list.load({ ...this.filters, currency: this.filters.currency.toUpperCase() }, page);
  }

  openCreate() {
    this.card = { name: '', currency: 'UZS', initialBalance: 0, expiryMonth: '' };
    this.error.set('');
    this.modal.set('create');
  }

  openAdjustment(card: Card) {
    this.selected.set(card);
    this.adjustment = { id: crypto.randomUUID(), amount: null, note: '' };
    this.error.set('');
    this.modal.set('adjust');
  }

  openManage(card: Card, mode: 'expiry' | 'status') {
    this.selected.set(card);
    this.card.expiryMonth = card.expiresOn?.slice(0, 7) ?? '';
    this.error.set('');
    this.modal.set(mode);
  }

  async saveExpiry() {
    const card = this.selected();
    if (card) await this.save(() => this.api.write('PUT', '/cards/' + card.id + '/expiry', {
      expiresOn: monthEnd(this.card.expiryMonth)
    }));
  }

  async toggleStatus() {
    const card = this.selected();
    if (card) await this.save(() => this.api.write('PUT', '/cards/' + card.id + '/status', { frozen: !card.frozen }));
  }

  openDelete(card: Card) {
    this.selected.set(card);
    this.error.set('');
    this.modal.set('delete');
  }

  async remove() {
    const card = this.selected();
    if (card) await this.save(() => this.api.write('DELETE', '/cards/' + card.id));
  }

  openHistory(card: Card) {
    const history = new ListData<CardAdjustment>(this.api, '/cards/' + card.id + '/adjustments');
    this.selected.set(card);
    this.history.set(history);
    this.modal.set('history');
    void history.load({});
  }

  async create() {
    if (!this.card.name.trim() || this.card.initialBalance === null) {
      this.error.set('Введите название и начальный остаток.');
      return;
    }
    await this.save(() => this.api.write('POST', '/cards', {
      name: this.card.name.trim(), currency: this.card.currency.toUpperCase(),
      initialBalance: this.card.initialBalance, expiresOn: monthEnd(this.card.expiryMonth)
    }));
  }

  timestamp(value: string) {
    return this.dateTime.format(new Date(value));
  }

  async adjust() {
    const card = this.selected();
    if (!card) return;
    if (!this.adjustment.amount) {
      this.error.set('Введите ненулевую сумму корректировки.');
      return;
    }
    await this.save(() => this.api.write('POST', '/cards/' + card.id + '/adjustments', this.adjustment));
  }

  private async save(action: () => Promise<unknown>) {
    if (this.busy()) return;
    this.error.set('');
    this.busy.set(true);
    try {
      await action();
      void this.alerts.sync();
      this.modal.set(null);
      await this.load(this.list.data().page);
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }
}
