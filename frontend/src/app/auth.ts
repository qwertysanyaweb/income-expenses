import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { Api, errorMessage } from './api';

@Component({
  imports: [FormsModule, RouterLink, LucideAngularModule],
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
  email = '';
  password = '';
  fullName = '';

  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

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
