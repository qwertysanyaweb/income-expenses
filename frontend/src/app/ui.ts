import { Component, ElementRef, computed, input, output, signal, viewChild } from '@angular/core';
import { LucideAngularModule } from 'lucide-angular';
import { Api, Page, Query, errorMessage } from './api';

export function localDate(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-');
}

export function dateLabel(value: string, options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }) {
  return new Intl.DateTimeFormat('ru', options).format(new Date(value + 'T12:00:00'));
}

export function money(amount: number, currency: string) {
  return new Intl.NumberFormat('ru', {
    style: 'currency', currency, maximumFractionDigits: 2, minimumFractionDigits: 0
  }).format(amount);
}

export class ListData<T> {
  readonly loading = signal(false);
  readonly error = signal('');
  readonly data = signal<Page<T>>({ items: [], page: 0, size: 10, totalElements: 0 });
  private request = 0;

  constructor(private readonly api: Api, private readonly path: string, private readonly size = 10) {}

  async load(filters: Query, page = 0) {
    const request = ++this.request;
    this.error.set('');
    this.loading.set(true);
    try {
      let result = await this.api.get<Page<T>>(this.path, { ...filters, page, size: this.size });
      if (request !== this.request) return;
      if (page > 0 && result.items.length === 0) {
        const last = Math.max(0, Math.ceil(result.totalElements / this.size) - 1);
        result = await this.api.get<Page<T>>(this.path, { ...filters, page: last, size: this.size });
      }
      if (request === this.request) this.data.set(result);
    } catch (error) {
      if (request === this.request) this.error.set(errorMessage(error));
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }
}

@Component({
  selector: 'saldo-pagination', imports: [LucideAngularModule],
  template: `
    @if (total() > 0) {
      <div class="pagination">
        <span>{{ from() }}–{{ to() }} из {{ total() }}</span>
        <div>
          <button class="icon-button" type="button" aria-label="Предыдущая страница" [disabled]="page() === 0 || busy()"
            (click)="change.emit(page() - 1)"><lucide-icon name="chevron-left" /></button>
          <button class="icon-button" type="button" aria-label="Следующая страница" [disabled]="to() >= total() || busy()"
            (click)="change.emit(page() + 1)"><lucide-icon name="chevron-right" /></button>
        </div>
      </div>
    }
  `
})
export class Pagination {
  readonly total = input.required<number>();
  readonly size = input.required<number>();
  readonly page = input.required<number>();
  readonly busy = input(false);
  readonly change = output<number>();
  readonly from = computed(() => this.page() * this.size() + 1);
  readonly to = computed(() => Math.min(this.total(), (this.page() + 1) * this.size()));
}

@Component({
  selector: 'saldo-empty', imports: [LucideAngularModule],
  template: `
    <div class="empty">
      <span class="icon-tile"><lucide-icon [name]="icon()" /></span>
      <strong>{{ title() }}</strong>
      <p>{{ detail() }}</p>
      <ng-content />
    </div>
  `
})
export class Empty {
  readonly icon = input('inbox');
  readonly title = input.required<string>();
  readonly detail = input.required<string>();
}

@Component({
  selector: 'saldo-modal',
  imports: [LucideAngularModule],
  template: `
    <dialog #dialog (cancel)="onCancel($event)" aria-labelledby="modal-title">
      <section class="dialog-content">
        <header><h2 id="modal-title">{{ title() }}</h2>
          <button type="button" class="icon-button" aria-label="Закрыть" [disabled]="busy()"
            (click)="dismiss.emit()"><lucide-icon name="x" /></button>
        </header>
        <ng-content />
      </section>
    </dialog>
  `
})
export class Modal {
  readonly title = input.required<string>();
  readonly busy = input(false);
  readonly dismiss = output<void>();

  ngAfterViewInit() {
    this.dialog().nativeElement.showModal();
  }

  onCancel(event: Event) {
    event.preventDefault();
    if (!this.busy()) this.dismiss.emit();
  }

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
}
