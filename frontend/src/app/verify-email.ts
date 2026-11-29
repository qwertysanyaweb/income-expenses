import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { firstValueFrom } from 'rxjs';
import { errorMessage } from './api';

@Component({
  imports: [RouterLink, LucideAngularModule],
  template: `
    <main class="verification-layout">
      <a class="brand" routerLink="/"><span class="brand-mark"><lucide-icon name="wallet" /></span> Saldo</a>
      <section class="panel verification-card">
        <span class="icon-tile large"><lucide-icon name="mail" /></span>
        <h1>{{ verified() ? 'E-mail подтверждён' : 'Подтверждение e-mail' }}</h1>
        @if (verified()) {
          <p class="muted">Теперь можно войти в Saldo.</p>
          <a class="button primary" routerLink="/login">Перейти ко входу <lucide-icon name="arrow-right" /></a>
        } @else {
          @if (error()) { <p class="alert" role="alert">{{ error() }}</p> }
          @if (validToken()) {
            <p class="muted">Подтвердите адрес, чтобы открыть доступ к аккаунту.</p>
            <button class="button primary" type="button" [disabled]="busy()" (click)="verify()">
              {{ busy() ? 'Подтверждаем…' : 'Подтвердить e-mail' }}
            </button>
          }
          <a class="text-button" routerLink="/login">Ко входу</a>
        }
      </section>
    </main>
  `,
})
export class VerifyEmail {
  private readonly http = inject(HttpClient);
  private readonly token = inject(ActivatedRoute).snapshot.queryParamMap.get('token') ?? '';
  readonly validToken = signal(/^[A-Za-z0-9_-]{43}$/.test(this.token));
  readonly error = signal(this.validToken() ? '' : 'Ссылка подтверждения недействительна.');
  readonly verified = signal(false);
  readonly busy = signal(false);

  async verify() {
    if (this.busy() || !this.validToken()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await firstValueFrom(this.http.post('/api/auth/verify-email', new HttpParams().set('token', this.token), {
        responseType: 'text', headers: { Accept: 'text/html' }
      }));
      this.verified.set(true);
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 400) {
        this.validToken.set(false);
        this.error.set('Ссылка уже использована или её срок истёк. Запросите новое письмо на экране входа.');
      } else {
        this.error.set(errorMessage(error));
      }
    } finally {
      this.busy.set(false);
    }
  }
}
