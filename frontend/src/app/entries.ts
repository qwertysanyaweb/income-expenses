import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { Api, Card, Category, Entry, EntryInput, EntryKind, errorMessage } from './api';
import { Empty, ListData, Modal, Pagination, dateLabel, localDate, money } from './ui';

interface EntryForm {
  kind: EntryKind; amount: number | null; currency: string; occurredOn: string; description: string; categoryId: string; cardId: string;
}

@Component({
  imports: [FormsModule, RouterLink, LucideAngularModule, Empty, Modal, Pagination],
  templateUrl: './entries.html',
})
export class Entries {
  private readonly api = inject(Api);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly list = new ListData<Entry>(this.api, '/entries');
  readonly categories = signal<Category[]>([]);
  readonly cards = signal<Card[]>([]);
  readonly cardsById = computed(() => new Map(this.cards().map(card => [card.id, card])));
  readonly cardsError = signal('');
  readonly categoriesError = signal('');
  readonly modal = signal<'form' | 'delete' | null>(null);
  readonly editing = signal<Entry | null>(null);
  readonly actionError = signal('');
  readonly saving = signal(false);
  readonly filtersOpen = signal(false);
  readonly filterKind = signal('');
  readonly dateLabel = dateLabel;
  readonly money = money;
  readonly categoriesById = computed(() => new Map(this.categories().map(category => [category.id, category.name])));
  filters = this.defaultFilters();
  form: EntryForm = this.emptyForm();

  constructor() {
    this.filters.cardId = this.route.snapshot.queryParamMap.get('cardId') ?? '';
    if (this.filters.cardId) this.filtersOpen.set(true);
    void this.loadCards();
    void this.load();
    void this.loadCategories();
    if (this.route.snapshot.queryParamMap.has('new')) {
      this.open();
      void this.router.navigate([], { relativeTo: this.route, queryParams: { new: null }, queryParamsHandling: 'merge', replaceUrl: true });
    }
  }

  async loadCategories() {
    this.categoriesError.set('');
    try {
      this.categories.set(await this.api.all<Category>('/categories'));
    } catch (error) {
      this.categoriesError.set(errorMessage(error));
    }
  }

  async loadCards() {
    this.cardsError.set('');
    try {
      this.cards.set(await this.api.all<Card>('/cards'));
    } catch (error) {
      this.cardsError.set(errorMessage(error));
    }
  }

  changeCard(id: string) {
    this.form.cardId = id;
    const card = this.cardsById().get(id);
    if (card) this.form.currency = card.currency;
  }

  load(page = 0) {
    return this.list.load({ ...this.filters, kind: this.filterKind(), currency: this.filters.currency.trim().toUpperCase() }, page);
  }

  chooseKind(kind: string) {
    this.filterKind.set(kind);
    this.filters.categoryId = '';
    void this.load();
  }

  reset() {
    this.filters = this.defaultFilters();
    this.filterKind.set('');
    void this.load();
  }

  open(entry: Entry | null = null) {
    this.editing.set(entry);
    this.form = entry ? { ...entry, categoryId: entry.categoryId ?? '', cardId: entry.cardId ?? '', description: entry.description ?? '' } : this.emptyForm();
    this.actionError.set('');
    if (!entry && this.filters.cardId && this.cardsById().get(this.filters.cardId)?.frozen === false) this.changeCard(this.filters.cardId);
    this.modal.set('form');
  }

  confirmDelete(entry: Entry) {
    this.editing.set(entry);
    this.actionError.set('');
    this.modal.set('delete');
  }

  changeKind(kind: EntryKind) {
    this.form.kind = kind;
    this.form.categoryId = '';
  }

  async save() {
    if (this.saving() || this.form.amount === null) return;
    const entry = this.editing();
    const data: EntryInput = {
      ...this.form, amount: this.form.amount, currency: this.form.currency.trim().toUpperCase(),
      categoryId: this.form.categoryId || null, cardId: this.form.cardId || null, description: this.form.description.trim() || null
    };
    await this.mutate(() => this.api.write(entry ? 'PUT' : 'POST', entry ? '/entries/' + entry.id : '/entries', data),
      entry ? this.list.data().page : 0);
  }

  async remove() {
    const entry = this.editing();
    if (entry) await this.mutate(() => this.api.write('DELETE', '/entries/' + entry.id));
  }

  private async mutate(action: () => Promise<unknown>, page = this.list.data().page) {
    if (this.saving()) return;
    this.saving.set(true);
    this.actionError.set('');
    try {
      await action();
      this.modal.set(null);
      await this.load(page);
    } catch (error) {
      this.actionError.set(errorMessage(error));
    } finally {
      this.saving.set(false);
    }
  }

  private defaultFilters() {
    return { categoryId: '', cardId: '', currency: '', from: '', to: '', minAmount: null as number | null,
      maxAmount: null as number | null, sort: 'occurredOn', direction: 'desc' };
  }

  private emptyForm(): EntryForm {
    return {
      kind: this.filterKind() === 'INCOME' ? 'INCOME' : 'EXPENSE', amount: null,
      currency: 'UZS', occurredOn: localDate(), description: '', categoryId: '', cardId: ''
    };
  }
}
