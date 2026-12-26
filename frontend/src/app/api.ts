import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { isNative, mobileServer, secureSession } from './mobile';

export type EntryKind = 'INCOME' | 'EXPENSE';
export type DepositKind = 'FIXED' | 'REPLENISHABLE';
export type CalculationUnit = 'DAY' | 'MONTH' | 'PERIOD';
export type Query = Record<string, string | number | null | undefined>;

export interface User { id: string; email: string; fullName: string | null; passwordRequired?: boolean }
export interface Session { accessToken: string; refreshToken: string; user: User }
export interface PendingRegistration { email: string; verificationRequired: boolean }
export interface Page<T> { items: T[]; page: number; size: number; totalElements: number }
export interface EntryInput {
  kind: EntryKind; amount: string | number; currency: string; occurredOn: string;
  description: string | null; categoryId: string | null; cardId: string | null;
}
export interface Entry extends EntryInput { id: string; amount: number; transferId: string | null; excludeFromTotals: boolean }
export type TransferKind = 'INTERNAL' | 'OUTGOING' | 'INCOMING';
export interface Transfer {
  id: string; kind: TransferKind; fromCardId: string | null; toCardId: string | null;
  fromCardName: string | null; toCardName: string | null; counterparty: string | null;
  amount: number; feePercent: number; fee: number; currency: string; occurredOn: string;
}
export interface Card { id: string; name: string; currency: string; initialBalance: number; balance: number; expiresOn: string | null; frozen: boolean }
export interface CardAdjustment { id: string; amount: number; note: string | null; createdAt: string }
export interface Category { id: string; name: string; kind: EntryKind; hasImage: boolean }
export interface Deposit {
  id: string; name: string; kind: DepositKind; principal: number; currentPrincipal?: number; currency: string;
  annualRate: number; startsOn: string; endsOn: string | null; fundedFromCard: boolean;
}
export interface TopUp { id: string; amount: number; occurredOn: string; cardId: string | null }
export type DepositMovementKind = 'WITHDRAWAL' | 'INTEREST';
export interface DepositMovement { id: string; kind: DepositMovementKind; amount: number; occurredOn: string; cardId: string | null }
export interface DepositMonth {
  month: string; from: string; to: string; openingPrincipal: number; topUps: number; withdrawals: number;
  closingPrincipal: number; principalChange: number; interest: number; movementInterestChange: number;
  interestPaid: number; projected: boolean;
}
export interface DepositBalance { principal: number; interestPaid: number }
export interface Calculation {
  from: string; to: string; days: number; currency: string; openingPrincipal: number;
  topUps: number; withdrawals: number; interest: number; closingPrincipal: number; closingBalance: number;
}

const SESSION_KEY = 'saldo.session';

@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);
  private readonly current = signal<Session | null>(isNative ? null : this.readSession());
  readonly session = this.current.asReadonly();
  private refreshInFlight?: Promise<Session>;
  private saveInFlight = Promise.resolve();

  async restoreMobileSession() {
    if (!isNative) return;
    try {
      const serverKey = 'saldo.android.server';
      if (localStorage.getItem(serverKey) !== mobileServer) {
        await secureSession.clear();
        localStorage.setItem(serverKey, mobileServer);
        return;
      }
      const { value } = await secureSession.read();
      this.current.set(this.parseSession(value ?? null));
    } catch {
      this.current.set(null);
    }
  }

  register(email: string, password: string, fullName: string) {
    return firstValueFrom(this.http.post<PendingRegistration>('/api/auth/register', { email, password, fullName }));
  }

  resend(email: string, password: string) {
    return firstValueFrom(this.http.post<void>('/api/auth/resend-verification', { email, password }));
  }

  async login(email: string, password: string) {
    await this.setSession(await firstValueFrom(this.http.post<Session>('/api/auth/login', { email, password })));
  }

  async logout() {
    let session = this.current();
    try {
      if (this.refreshInFlight) session = await this.refreshInFlight;
      if (session) {
        await firstValueFrom(this.http.post<void>('/api/auth/logout', { refreshToken: session.refreshToken }));
      }
    } finally {
      await this.setSession(null);
    }
  }

  googleChallenge() {
    return firstValueFrom(this.http.post<{ enabled: false } | { enabled: true; clientId: string; nonce: string }>(
      '/api/auth/google/challenge', {}
    ));
  }

  async googleLogin(credential: string, password?: string) {
    await this.setSession(await firstValueFrom(this.http.post<Session>('/api/auth/google', { credential, password })));
  }

  async deleteAccount(proof: { password: string } | { credential: string }) {
    await this.authorized(token => firstValueFrom(this.http.post<void>('/api/auth/delete-account', proof, {
      headers: { Authorization: 'Bearer ' + token }
    })));
    await this.setSession(null);
  }

  get<T>(path: string, query: Query = {}) {
    const params = Object.entries(query).reduce((result, [key, value]) =>
      value === undefined || value === null || value === '' ? result : result.set(key, value), new HttpParams());
    return this.authorized(token => firstValueFrom(this.http.get<T>('/api' + path, {
      params, headers: { Authorization: 'Bearer ' + token }
    })));
  }

  image(path: string) {
    return this.authorized(token => firstValueFrom(this.http.get('/api' + path, {
      responseType: 'blob', headers: { Authorization: 'Bearer ' + token }
    })));
  }

  write<T>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown) {
    return this.authorized(token => firstValueFrom(this.http.request<T>(method, '/api' + path, {
      body, headers: { Authorization: 'Bearer ' + token }
    })));
  }

  async all<T>(path: string, query: Query = {}) {
    const items: T[] = [];
    for (let page = 0; ; page++) {
      const result = await this.get<Page<T>>(path, { ...query, page, size: 100 });
      items.push(...result.items);
      if (result.items.length < result.size || (page + 1) * result.size >= result.totalElements) return items;
    }
  }

  private async authorized<T>(request: (token: string) => Promise<T>): Promise<T> {
    const session = this.current();
    if (!session) throw new Error('Войдите в Saldo.');
    try {
      return await request(session.accessToken);
    } catch (error) {
      if (!(error instanceof HttpErrorResponse) || error.status !== 401) throw error;
      const current = this.current();
      if (!current || current.user.id !== session.user.id) throw error;
      const renewed = current.accessToken === session.accessToken ? await this.refresh(current) : current;
      return request(renewed.accessToken);
    }
  }

  private refresh(session: Session): Promise<Session> {
    this.refreshInFlight ??= firstValueFrom(this.http.post<Session>('/api/auth/refresh', {
      refreshToken: session.refreshToken
    })).then(async renewed => {
      if (this.current() === session) await this.setSession(renewed);
      return renewed;
    }).catch(async (error: unknown) => {
      if (this.current() === session && error instanceof HttpErrorResponse && error.status === 401) {
        await this.setSession(null);
      }
      throw error;
    }).finally(() => this.refreshInFlight = undefined);
    return this.refreshInFlight;
  }

  private readSession(): Session | null {
    try {
      return this.parseSession(sessionStorage.getItem(SESSION_KEY));
    } catch {
      return null;
    }
  }

  private parseSession(value: string | null): Session | null {
    try {
      const session = JSON.parse(value ?? 'null') as Session | null;
      return session?.accessToken && session.refreshToken && session.user?.id ? session : null;
    } catch {
      return null;
    }
  }

  private async setSession(session: Session | null) {
    this.current.set(session);
    if (isNative) {
      this.saveInFlight = this.saveInFlight.then(() => session
        ? secureSession.write({ value: JSON.stringify(session) }) : secureSession.clear()
      ).catch(() => undefined);
      await this.saveInFlight;
      return;
    }
    try {
      if (session) sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
      else sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // The in-memory session still works when browser storage is disabled.
    }
  }
}

export function errorMessage(error: unknown) {
  if (!(error instanceof HttpErrorResponse)) {
    return error instanceof Error ? error.message : 'Не удалось выполнить действие.';
  }
  switch (error.error?.message) {
    case 'Choose valid transfer participants': return 'Проверьте карты и направление перевода.';
    case 'Transfer entry is managed from transfers': return 'Эта операция относится к переводу. Откройте раздел «Переводы».';
    case 'Insufficient deposit principal on the recorded date': return 'Недостаточно средств на вкладе на эту дату или изменится остаток на дату более позднего снятия.';
    case 'Existing deposit movements are incompatible with the new terms': return 'Движения по вкладу несовместимы с новыми условиями.';
    case 'Card is frozen': return 'Карта заморожена. Активируйте её в разделе «Карты».';
    case 'Choose your card in the operation currency': return 'Выберите свою карту в валюте операции.';
    case 'Insufficient card balance': return 'На карте недостаточно средств.';
    case 'Choose your card in the deposit currency': return 'Выберите свою карту в валюте вклада.';
    case 'Deposit expense is managed from the deposit': return 'Операция связана с вкладом. Управляйте ей в разделе «Вклады».';
  }
  switch (error.status) {
    case 0: return 'Связь с Saldo потеряна. Повторите попытку.';
    case 401: return 'Неверные данные для входа или сеанс истёк.';
    case 403: return 'Подтвердите e-mail по ссылке из письма.';
    case 404: return 'Запись не найдена.';
    case 409: return error.error?.message === 'Email is already registered'
      ? 'Этот адрес уже зарегистрирован.' : 'Запись с такими данными уже существует.';
    case 413: return 'Размер изображения превышает 2 МБ.';
    case 429: return 'Подождите минуту перед повторной отправкой.';
    case 503: return 'Сервис временно недоступен. Повторите попытку позже.';
    default: return typeof error.error?.message === 'string' ? error.error.message : 'Не удалось выполнить действие.';
  }
}
