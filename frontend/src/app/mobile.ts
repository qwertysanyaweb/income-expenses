import { HttpInterceptorFn } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { throwError } from 'rxjs';

interface SecureSessionPlugin {
  read(): Promise<{ value?: string }>;
  write(options: { value: string }): Promise<void>;
  clear(): Promise<void>;
}

export const secureSession = registerPlugin<SecureSessionPlugin>('SaldoSession');
export const isNative = Capacitor.getPlatform() === 'android';

@Injectable({ providedIn: 'root' })
export class MobileServer {
  private readonly key = 'saldo.android.server';
  private readonly current = signal(isNative ? localStorage.getItem(this.key) ?? '' : '');
  readonly address = this.current.asReadonly();

  normalize(raw: string): string {
    try {
      const url = new URL(raw.trim());
      const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
      if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
          url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error();
      return url.origin;
    } catch {
      throw new Error('Введите адрес HTTPS без пути, например https://saldo.example.com.');
    }
  }

  save(address: string) {
    localStorage.setItem(this.key, address);
    this.current.set(address);
  }
}

export const mobileApi: HttpInterceptorFn = (request, next) => {
  if (!isNative || !request.url.startsWith('/api/')) return next(request);
  const base = inject(MobileServer).address();
  if (!base) return throwError(() => new Error('Укажите адрес сервера Saldo.'));
  return next(request.clone({ url: base + request.url }));
};
