import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { Api, Card, Category, Deposit, Entry, errorMessage } from './api';
import { daysToExpiry, expiryLabel } from './card-alerts';
import { Empty, dateLabel, localDate, money } from './ui';

@Component({
  imports: [FormsModule, RouterLink, LucideAngularModule, Empty],
  templateUrl: './overview.html',
})
export class Overview {
  private readonly api = inject(Api);
  private readonly entries = signal<Entry[]>([]);
  private readonly categories = signal<Category[]>([]);
  readonly recent = signal<Entry[]>([]);
  readonly tabs = [
    { id: 'recent', label: 'Операции' },
    { id: 'deposits', label: 'Вклады' },
    { id: 'cards', label: 'Карты' },
  ] as const;
  readonly activeTab = signal<typeof this.tabs[number]['id']>('recent');
  readonly cards = signal<Card[]>([]);
  readonly cardsLoading = signal(true);
  readonly cardsError = signal('');
  readonly deposits = signal<Deposit[]>([]);
  readonly depositsLoading = signal(true);
  readonly depositsError = signal('');
  readonly loading = signal(true);
  readonly error = signal('');
  readonly currency = signal('UZS');
  readonly period = signal(6);
  readonly expiryLabel = expiryLabel;
  readonly daysToExpiry = daysToExpiry;
  readonly dateLabel = dateLabel;
  readonly money = money;
  readonly today = dateLabel(localDate(), { weekday: 'long', day: 'numeric', month: 'long' });
  private readonly months = Array.from({ length: 6 }, (_, index) => {
    const now = new Date();
    return localDate(new Date(now.getFullYear(), now.getMonth() - 5 + index, 1));
  });
  readonly currencies = computed(() => [...new Set(['UZS', 'USD', 'EUR', ...this.entries().map(entry => entry.currency)])]);
  readonly categoriesById = computed(() => new Map(this.categories().map(category => [category.id, category.name])));
  readonly chart = computed(() => {
    const months = this.months.slice(-this.period());
    const totals = new Map(months.map(month => [month.slice(0, 7), { income: 0, expense: 0 }]));
    for (const entry of this.entries()) {
      if (entry.currency !== this.currency()) continue;
      const month = totals.get(entry.occurredOn.slice(0, 7));
      if (month) month[entry.kind === 'INCOME' ? 'income' : 'expense'] += entry.amount;
    }
    return months.map(date => ({ date, ...totals.get(date.slice(0, 7))! }));
  });
  readonly income = computed(() => this.chart().reduce((sum, month) => sum + month.income, 0));
  readonly expense = computed(() => this.chart().reduce((sum, month) => sum + month.expense, 0));
  readonly ceiling = computed(() => {
    const max = Math.max(0, ...this.chart().flatMap(month => [month.income, month.expense]));
    if (!max) return 1;
    const step = 10 ** Math.floor(Math.log10(max));
    return Math.ceil(max / step) * step;
  });

  constructor() {
    void this.load();
    void this.loadCards();
    void this.loadDeposits();
  }

  onTabKey(event: KeyboardEvent) {
    const buttons = Array.from((event.currentTarget as HTMLElement).parentElement!
      .querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const current = this.tabs.findIndex(tab => tab.id === this.activeTab());
    const length = this.tabs.length;
    let next: number;
    switch (event.key) {
      case 'ArrowLeft': next = (current - 1 + length) % length; break;
      case 'ArrowRight': next = (current + 1) % length; break;
      case 'Home': next = 0; break;
      case 'End': next = length - 1; break;
      default: return;
    }
    event.preventDefault();
    this.activeTab.set(this.tabs[next].id);
    buttons[next]?.focus();
  }

  async loadCards() {
    this.cardsLoading.set(true);
    this.cardsError.set('');
    try {
      this.cards.set(await this.api.all<Card>('/cards'));
    } catch (error) {
      this.cardsError.set(errorMessage(error));
    } finally {
      this.cardsLoading.set(false);
    }
  }

  async loadDeposits() {
    this.depositsLoading.set(true);
    this.depositsError.set('');
    try {
      this.deposits.set(await this.api.all<Deposit>('/deposits'));
    } catch (error) {
      this.depositsError.set(errorMessage(error));
    } finally {
      this.depositsLoading.set(false);
    }
  }

  async load() {
    this.loading.set(true);
    this.error.set('');
    try {
      const [entries, recent, categories] = await Promise.all([
        this.api.all<Entry>('/entries', { from: this.months[0], to: localDate(), excludeFromTotals: 'false' }),
        this.api.get<{ items: Entry[] }>('/entries', { size: 5 }),
        this.api.all<Category>('/categories')
      ]);
      this.entries.set(entries);
      this.recent.set(recent.items);
      this.categories.set(categories);
      const currencies = new Set(entries.map(entry => entry.currency));
      const first = entries.at(0);
      if (!currencies.has(this.currency()) && first) this.currency.set(first.currency);
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.loading.set(false);
    }
  }

  categoryName(entry: Entry) {
    return this.categoriesById().get(entry.categoryId ?? '') || 'Без категории';
  }
}
