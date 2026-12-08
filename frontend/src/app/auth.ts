import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { Api, errorMessage } from './api';
import { GoogleButton } from './google-button';

@Component({
  imports: [FormsModule, RouterLink, LucideAngularModule, GoogleButton],
  templateUrl: './auth.html',
})
export class AuthPage {
  readonly view = input<'login' | 'register'>('login');
  readonly registering = computed(() => this.view() === 'register');
  readonly pending = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly showPassword = signal(false);
  readonly googleToLink = signal('');
  email = '';
  password = '';
  fullName = '';

  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  async googleLogin(credential: string, password?: string) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.api.googleLogin(credential, password);
      await this.router.navigateByUrl(this.route.snapshot.queryParamMap.get('deleteAccount') === 'true' ? '/delete-account' : '/');
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 409 &&
          error.error?.message === 'Enter your Saldo password to link Google') {
        this.googleToLink.set(credential);
        this.password = '';
      } else if (error instanceof HttpErrorResponse && error.error?.message === 'Incorrect password') {
        this.error.set('Пароль Saldo не подошёл.');
      } else {
        this.googleToLink.set('');
        this.error.set('Не удалось войти через Google. Повтори попытку или войди по e-mail.');
      }
    } finally {
      this.busy.set(false);
    }
  }

  async submit() {
    if (this.busy()) return;
    this.error.set('');
    this.notice.set('');
    this.busy.set(true);
    try {
      if (this.registering()) {
        const result = await this.api.register(this.email.trim(), this.password, this.fullName.trim());
        this.email = result.email;
        this.pending.set(true);
      } else {
        await this.api.login(this.email.trim(), this.password);
        await this.router.navigateByUrl(this.route.snapshot.queryParamMap.get('deleteAccount') === 'true' ? '/delete-account' : '/');
      }
    } catch (error) {
      if (!this.registering() && error instanceof HttpErrorResponse && error.status === 403) {
        this.pending.set(true);
      } else {
        this.error.set(errorMessage(error));
      }
    } finally {
      this.busy.set(false);
    }
  }

  async resend() {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      await this.api.resend(this.email.trim(), this.password);
      this.notice.set('Если адрес ещё не подтверждён, мы отправили новое письмо.');
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  backToLogin() {
    this.pending.set(false);
    this.error.set('');
    this.notice.set('');
    void this.router.navigateByUrl('/login');
  }
}
