import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { CardAlerts } from './card-alerts';
import { Api, errorMessage } from './api';
import { MobileServer } from './mobile';

@Component({
  imports: [FormsModule, LucideAngularModule],
  template: `
    <main class="verification-layout">
      <section class="panel verification-card">
        <span class="icon-tile large"><lucide-icon name="settings" /></span>
        <h1>Сервер Saldo</h1>
        <p class="muted">Укажите адрес Saldo, который открывается на телефоне. Здесь будут доступны те же данные, что и в веб-версии.</p>
        <form class="stacked-form wide" ngNativeValidate (ngSubmit)="save()">
          <label>Адрес сервера<input [(ngModel)]="address" name="address" type="url" inputmode="url"
            autocomplete="url" placeholder="https://saldo.example.com" required></label>
          @if (error()) { <p class="alert" role="alert">{{ error() }}</p> }
          <button type="submit" class="button primary" [disabled]="busy()">Сохранить адрес</button>
          <button type="button" class="button secondary" [disabled]="busy()" (click)="cancel()">Назад</button>
        </form>
      </section>
    </main>
  `,
})
export class ServerSettings {
  private readonly alerts = inject(CardAlerts);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly server = inject(MobileServer);
  readonly busy = signal(false);
  readonly error = signal('');
  address = this.server.address();

  async save() {
    if (this.busy()) return;
    this.error.set('');
    this.busy.set(true);
    try {
      const address = this.server.normalize(this.address);
      if (address !== this.server.address()) {
        await this.api.logout().catch(() => undefined);
        await this.alerts.sync();
        this.server.save(address);
      }
      await this.router.navigateByUrl(this.api.session() ? '/' : '/login', { replaceUrl: true });
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  cancel() {
    void this.router.navigateByUrl(this.api.session() ? '/' : '/login');
  }
}
