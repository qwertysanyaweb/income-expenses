import { Component, computed, DestroyRef, effect, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { Api, errorMessage } from './api';
import { App as NativeApp } from '@capacitor/app';
import { CardAlerts } from './card-alerts';
import { isNative } from './mobile';

@Component({
  imports: [RouterLink, RouterLinkActive, RouterOutlet, LucideAngularModule],
  templateUrl: './shell.html',
})
export class Shell {
  private readonly api = inject(Api);
  private readonly destroy = inject(DestroyRef);
  private readonly alerts = inject(CardAlerts);
  private readonly router = inject(Router);
  readonly user = computed(() => this.api.session()?.user);
  readonly displayName = computed(() => this.user()?.fullName || this.user()?.email || '');
  readonly initials = computed(() => this.displayName().split(/[\s@]+/).slice(0, 2)
    .map(part => part.charAt(0).toUpperCase()).join(''));
  readonly signingOut = signal(false);
  readonly native = isNative;
  readonly error = signal('');
  readonly navigation = [
    { name: 'Обзор', icon: 'layout-dashboard', route: '/' },
    { name: 'Операции', icon: 'arrow-left-right', route: '/entries' },
    { name: 'Карты', icon: 'credit-card', route: '/cards' },
    { name: 'Категории', icon: 'tags', route: '/categories' },
    { name: 'Вклады', icon: 'landmark', route: '/deposits' },
  ];

  constructor() {
    if (isNative) {
      void NativeApp.addListener('appStateChange', state => {
        if (state.isActive) void this.alerts.sync();
      }).then(handle => {
        this.destroy.onDestroy(() => void handle.remove());
      });
    }
    const userId = computed(() => this.user()?.id);
    effect(() => {
      const signedIn = !!userId();
      void this.alerts.sync();
      if (!signedIn) void this.router.navigateByUrl('/login', { replaceUrl: true });
    });
  }

  async logout() {
    this.signingOut.set(true);
    try {
      await this.api.logout();
      await this.alerts.sync();
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.signingOut.set(false);
    }
  }
}
