import { Injectable, inject, signal } from '@angular/core';
import { LocalNotifications, LocalNotificationSchema } from '@capacitor/local-notifications';
import { Api, Card } from './api';
import { isNative } from './mobile';
import { dateLabel } from './ui';

const FIRST_ID = 710_000;
const END_ID = 800_000;
const CHANNEL = 'saldo-card-expiry';

export function daysToExpiry(date: string, today = new Date()): number {
  const [year, month, day] = date.split('-').map(Number);
  const end = new Date(0);
  end.setUTCFullYear(year, month - 1, day);
  return Math.round((end.getTime() - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86_400_000);
}

export function expiryLabel(date: string | null): string {
  if (!date) return 'Срок не указан';
  const days = daysToExpiry(date);
  if (days < 0) return 'Срок истёк';
  if (days === 0) return 'Истекает сегодня';
  return 'Действует до ' + dateLabel(date);
}

export function monthEnd(value: string): string | null {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value);
  if (!match || match[1] === '0000') return null;
  const end = new Date(0);
  end.setUTCFullYear(Number(match[1]), Number(match[2]), 0);
  return value + '-' + end.getUTCDate();
}

@Injectable({ providedIn: 'root' })
export class CardAlerts {
  private readonly api = inject(Api);
  private work = Promise.resolve();
  private revision = 0;
  readonly allowed = signal(false);
  readonly error = signal('');

  async enable() {
    if (!isNative) return;
    this.error.set('');
    try {
      const permission = await LocalNotifications.requestPermissions();
      if (permission.display !== 'granted') {
        this.error.set('Разрешите уведомления Saldo в настройках Android.');
        return;
      }
      await this.sync();
    } catch {
      this.error.set('Не удалось включить уведомления.');
    }
  }

  sync() {
    if (!isNative) return Promise.resolve();
    const revision = ++this.revision;
    this.work = this.work.then(async () => {
      if (revision !== this.revision) return;
      const userId = this.api.session()?.user.id;
      if (!userId) {
        await this.cancel();
        this.allowed.set(false);
        return;
      }
      const permission = await LocalNotifications.checkPermissions();
      this.allowed.set(permission.display === 'granted');
      if (!this.allowed()) return;

      const cards = await this.api.all<Card>('/cards');
      if (revision !== this.revision || this.api.session()?.user.id !== userId) return;
      await LocalNotifications.createChannel({ id: CHANNEL, name: 'Срок действия карт', importance: 3, visibility: 0 });
      const notifications = this.reminders(cards);
      await this.cancel();
      if (notifications.length && revision === this.revision) {
        await LocalNotifications.schedule({ notifications });
      }
      this.error.set('');
    }).catch(() => {
      this.error.set('Не удалось обновить напоминания. Откройте Saldo, чтобы попробовать снова.');
    });
    return this.work;
  }

  private async cancel() {
    const { notifications } = await LocalNotifications.getPending();
    const saldoNotifications = notifications.filter(item => item.id >= FIRST_ID && item.id < END_ID);
    if (saldoNotifications.length) await LocalNotifications.cancel({ notifications: saldoNotifications });
  }

  private reminders(cards: Card[]): LocalNotificationSchema[] {
    const now = Date.now();
    const result: LocalNotificationSchema[] = [];
    for (const card of cards) {
      if (!card.expiresOn) continue;
      const [year, month, day] = card.expiresOn.split('-').map(Number);
      for (const offset of [30, 7, 0]) {
        const at = new Date(year, month - 1, day - offset, 9);
        if (at.getTime() <= now || FIRST_ID + result.length >= END_ID) continue;
        result.push({
          id: FIRST_ID + result.length, title: 'Срок действия карты',
          body: card.name + ' · ' + (offset ? 'до окончания ' + offset + ' дн.' : 'срок истекает сегодня'),
          channelId: CHANNEL, schedule: { at }, autoCancel: true, isExactNotification: false,
        });
      }
    }
    return result;
  }
}
