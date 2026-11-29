import { Component, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideAngularModule } from 'lucide-angular';
import { Api, Category, EntryKind, errorMessage } from './api';
import { Empty, ListData, Modal, Pagination } from './ui';

@Component({
  selector: 'saldo-category-image', imports: [LucideAngularModule],
  template: `
    <span class="category-icon" [class.income-tone]="category().kind === 'INCOME'">
      @if (url()) { <img [src]="url()" alt=""> } @else { <lucide-icon name="tags" /> }
    </span>
  `
})
export class CategoryImage {
  readonly category = input.required<Category>();
  readonly url = signal('');
  private readonly api = inject(Api);

  constructor() {
    effect(onCleanup => {
      const category = this.category();
      let mounted = true;
      let url = '';
      this.url.set('');
      if (category.hasImage) {
        void this.api.image('/categories/' + category.id + '/image').then(blob => {
          if (mounted) {
            url = URL.createObjectURL(blob);
            this.url.set(url);
          }
        }).catch(() => undefined);
      }
      onCleanup(() => {
        mounted = false;
        if (url) URL.revokeObjectURL(url);
      });
    });
  }
}

@Component({
  imports: [FormsModule, LucideAngularModule, Empty, Modal, Pagination, CategoryImage],
  templateUrl: './categories.html',
})
export class Categories {
  private readonly api = inject(Api);
  readonly list = new ListData<Category>(this.api, '/categories', 12);
  readonly modal = signal<'form' | 'image' | 'delete' | null>(null);
  readonly selected = signal<Category | null>(null);
  readonly error = signal('');
  readonly busy = signal(false);
  readonly file = signal<File | null>(null);
  filters = this.defaultFilters();
  name = '';
  kind: EntryKind = 'EXPENSE';

  constructor() {
    void this.load();
  }

  load(page = 0) {
    return this.list.load({ ...this.filters, name: this.filters.name.trim() }, page);
  }

  reset() {
    this.filters = this.defaultFilters();
    void this.load();
  }

  open(mode: 'form' | 'image' | 'delete', category: Category | null = null) {
    this.selected.set(category);
    this.name = category?.name ?? '';
    this.kind = category?.kind ?? 'EXPENSE';
    this.error.set('');
    this.file.set(null);
    this.modal.set(mode);
  }

  chooseFile(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.item(0);
    this.file.set(null);
    this.error.set('');
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 2 * 1024 * 1024) {
      input.value = '';
      this.error.set('Выберите PNG или JPEG размером до 2 МБ.');
      return;
    }
    this.file.set(file);
  }

  async save() {
    const category = this.selected();
    const name = this.name.trim();
    if (!name) {
      this.error.set('Введите название категории.');
      return;
    }
    await this.mutate(() => category
      ? this.api.write('PUT', '/categories/' + category.id, { name })
      : this.api.write('POST', '/categories', { name, kind: this.kind }));
  }

  async upload() {
    const category = this.selected();
    const file = this.file();
    if (!category || !file) return;
    const body = new FormData();
    body.append('file', file);
    await this.mutate(() => this.api.write('PUT', '/categories/' + category.id + '/image', body));
  }

  async remove(imageOnly = false) {
    const category = this.selected();
    if (category) {
      await this.mutate(() => this.api.write('DELETE', '/categories/' + category.id + (imageOnly ? '/image' : '')));
    }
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
    return { name: '', kind: '', sort: 'name', direction: 'asc' };
  }
}
