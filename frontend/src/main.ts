import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { Component, importProvidersFrom, inject, provideAppInitializer } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { CanActivateFn, Router, RouterOutlet, Routes, provideRouter, withComponentInputBinding } from '@angular/router';
import {
  Activity, ArrowDownLeft, ArrowLeftRight, ArrowRight, ArrowUpRight, CalendarDays, ChevronLeft, ChevronRight, CreditCard,
  Eye, EyeOff, Inbox, KeyRound, Landmark, LayoutDashboard, LogOut, LucideAngularModule, Mail, Pencil,
  Plus, Search, SlidersHorizontal, Tags, Trash2, TrendingUp, Upload, UserRoundPlus, Wallet, X
} from 'lucide-angular';
import { App as NativeApp } from '@capacitor/app';
import { Api } from './app/api';
import { isNative, mobileApi } from './app/mobile';
import { AuthPage } from './app/auth';
import { Shell } from './app/shell';

const authenticated: CanActivateFn = () => !!inject(Api).session() || inject(Router).createUrlTree(['/login']);
const guest: CanActivateFn = () => !inject(Api).session() || inject(Router).createUrlTree(['/']);

const routes: Routes = [
  { path: 'privacy', loadComponent: () => import('./app/account-pages').then(module => module.PrivacyPage) },
  { path: 'delete-account', loadComponent: () => import('./app/account-pages').then(module => module.DeleteAccountPage) },
  { path: 'verify-email', loadComponent: () => import('./app/verify-email').then(module => module.VerifyEmail) },
  { path: 'login', component: AuthPage, canActivate: [guest], data: { view: 'login' } },
  { path: 'register', component: AuthPage, canActivate: [guest], data: { view: 'register' } },
  {
    path: '', component: Shell, canActivate: [authenticated], children: [
      { path: '', loadComponent: () => import('./app/overview').then(module => module.Overview) },
      { path: 'entries', loadComponent: () => import('./app/entries').then(module => module.Entries) },
      { path: 'transfers', loadComponent: () => import('./app/transfers').then(module => module.Transfers) },
      { path: 'cards', loadComponent: () => import('./app/cards').then(module => module.Cards) },
      { path: 'categories', loadComponent: () => import('./app/categories').then(module => module.Categories) },
      { path: 'deposits/:id', loadComponent: () => import('./app/deposit-detail').then(module => module.DepositDetail) },
      { path: 'deposits', loadComponent: () => import('./app/deposits').then(module => module.Deposits) },
    ]
  },
  { path: '**', redirectTo: '' },
];

@Component({ selector: 'saldo-root', imports: [RouterOutlet], template: '<router-outlet />' })
class App {
  constructor() {
    if (!isNative) return;
    document.documentElement.classList.add('native-android');
    const router = inject(Router);
    void NativeApp.addListener('backButton', () => {
      const dialog = document.querySelector<HTMLDialogElement>('dialog[open]');
      if (dialog) {
        dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      } else if (router.url.startsWith('/transfers')) {
        void router.navigateByUrl('/entries');
      } else if (router.url.startsWith('/deposits/')) {
        void router.navigateByUrl('/deposits');
      } else if (router.url !== '/' && router.url !== '/login') {
        void router.navigateByUrl('/');
      } else {
        void NativeApp.minimizeApp();
      }
    });
  }
}

bootstrapApplication(App, {
  providers: [
    provideHttpClient(withInterceptors([mobileApi])),
    provideAppInitializer(() => inject(Api).restoreMobileSession()),
    provideRouter(routes, withComponentInputBinding()),
    importProvidersFrom(LucideAngularModule.pick({
      Activity, ArrowDownLeft, ArrowLeftRight, ArrowRight, ArrowUpRight, CalendarDays, ChevronLeft, ChevronRight, CreditCard,
      Eye, EyeOff, Inbox, KeyRound, Landmark, LayoutDashboard, LogOut, Mail, Pencil, Plus, Search, SlidersHorizontal,
      Tags, Trash2, TrendingUp, Upload, UserRoundPlus, Wallet, X
    })),
  ]
}).catch(error => console.error(error));
