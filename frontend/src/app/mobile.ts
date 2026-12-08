import { HttpInterceptorFn } from '@angular/common/http';
import { Capacitor, registerPlugin } from '@capacitor/core';

interface SecureSessionPlugin {
  read(): Promise<{ value?: string }>;
  write(options: { value: string }): Promise<void>;
  clear(): Promise<void>;
}

export const secureSession = registerPlugin<SecureSessionPlugin>('SaldoSession');
export const nativeGoogle = registerPlugin<{
  signIn(options: { clientId: string; nonce: string }): Promise<{ credential?: string }>;
}>('SaldoGoogle');
export const isNative = Capacitor.getPlatform() === 'android';
export const mobileServer = 'https://saldo.weblandgroup.com';

export const mobileApi: HttpInterceptorFn = (request, next) => {
  if (!isNative || !request.url.startsWith('/api/')) return next(request);
  return next(request.clone({ url: mobileServer + request.url }));
};
