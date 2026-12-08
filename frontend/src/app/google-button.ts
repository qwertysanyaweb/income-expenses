import { Component, ElementRef, OnDestroy, ViewChild, inject, output, signal } from '@angular/core';
import { Api } from './api';
import { isNative, nativeGoogle } from './mobile';

interface GoogleButtonApi {
  initialize(options: { client_id: string; nonce: string; callback: (response: { credential: string }) => void }): void;
  renderButton(element: HTMLElement, options: { theme: string; size: string }): void;
}

let googleScript: Promise<GoogleButtonApi> | undefined;

function loadGoogle() {
  return googleScript ??= new Promise<GoogleButtonApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onerror = () => {
      script.remove();
      googleScript = undefined;
      reject(new Error('Google Sign-In could not load'));
    };
    script.onload = () => {
      const api = (window as Window & { google?: { accounts: { id: GoogleButtonApi } } }).google?.accounts.id;
      if (api) resolve(api);
      else reject(new Error('Google Sign-In could not initialize'));
    };
    document.head.append(script);
  });
}

@Component({
  selector: 'saldo-google-button',
  template: `
    <div #googleButton></div>
    @if (native && enabled()) {
      <button class="google-native-button" type="button" [disabled]="busy()" (click)="startAndroid()">
        <img src="google-g.png" width="18" height="18" alt=""> Войти через Google
      </button>
    }
    @if (error()) { <p class="alert" role="alert">{{ error() }}</p> }
  `,
  styles: `
    .google-native-button { display: inline-flex; align-items: center; gap: 10px; min-height: 44px;
      padding: 0 12px; border: 1px solid #747775; border-radius: 4px; color: #1f1f1f;
      background: #fff; font-size: 14px; font-weight: 500; }
    .google-native-button:disabled { opacity: .65; }
  `,
})
export class GoogleButton implements OnDestroy {
  @ViewChild('googleButton', { static: true }) private host!: ElementRef<HTMLElement>;
  private readonly api = inject(Api);
  readonly credential = output<string>();
  readonly native = isNative;
  readonly enabled = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  private destroyed = false;

  async ngAfterViewInit() {
    try {
      const config = await this.api.googleChallenge();
      if (!config.enabled || this.destroyed) return;
      this.enabled.set(true);
      if (this.native) return;
      const google = await loadGoogle();
      if (this.destroyed) return;
      google.initialize({ client_id: config.clientId, nonce: config.nonce,
        callback: ({ credential }) => { if (!this.destroyed) this.credential.emit(credential); } });
      google.renderButton(this.host.nativeElement, { theme: 'outline', size: 'large' });
    } catch {
      if (this.enabled()) this.error.set('Не удалось загрузить вход через Google.');
    }
  }

  async startAndroid() {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const config = await this.api.googleChallenge();
      if (!config.enabled) return;
      const result = await nativeGoogle.signIn({ clientId: config.clientId, nonce: config.nonce });
      if (result.credential && !this.destroyed) this.credential.emit(result.credential);
    } catch {
      this.error.set('Не удалось войти через Google. Повтори попытку.');
    } finally {
      this.busy.set(false);
    }
  }

  ngOnDestroy() { this.destroyed = true; }
}
