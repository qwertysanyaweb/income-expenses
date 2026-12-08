import { HttpErrorResponse } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Api, errorMessage } from './api';
import { CardAlerts } from './card-alerts';

@Component({
  imports: [RouterLink],
  template: `
    <main class="panel account-page">
      <a routerLink="/">Saldo</a>
      <h1>Политика конфиденциальности Saldo</h1>
      <p>Saldo помогает вести личный финансовый учёт. Сервис хранит записи, которые вы вводите вручную.</p>
      <h2>Какие данные обрабатываем</h2>
      <p>Для аккаунта мы храним имя, e-mail и хеш пароля. Для работы сервиса храним введённые вами сведения о
        доходах, расходах, картах, переводах и вкладах, а также загруженные изображения категорий. Saldo не запрашивает
        реквизиты банковских карт и доступ к интернет-банку. Пожалуйста, не вводите полные номера карт, PIN или CVV.</p>
      <h2>Как используем данные</h2>
      <p>Данные нужны для входа, подтверждения e-mail, синхронизации записей между устройствами и расчётов в приложении.
        Saldo использует EraHost для размещения сервера, базы и доставки писем подтверждения.
        Приложение не использует данные для рекламы и не продаёт их.</p>
      <h2>Хранение и защита</h2>
      <p>Данные передаются по HTTPS и хранятся в аккаунте, пока вы его используете. Пароли хранятся в виде хешей.
        Android хранит данные сеанса в защищённом хранилище устройства.</p>
      <h2>Удаление аккаунта</h2>
      <p>На странице <a routerLink="/delete-account">«Удаление аккаунта»</a> можно удалить аккаунт и связанные записи из
        рабочей базы. Для подтверждения потребуются вход и пароль. Копии, ранее созданные хостингом,
        могут сохраняться до окончания срока их хранения.</p>
      <p>Вопросы о данных и конфиденциальности можно отправить на <a href="mailto:saldo@weblandgroup.com">saldo@weblandgroup.com</a>.</p>
    </main>
  `,
})
export class PrivacyPage {}

@Component({
  imports: [FormsModule, RouterLink],
  template: `
    <main class="panel account-page">
      <a routerLink="/">Saldo</a>
      <h1>Удаление аккаунта</h1>
      @if (deleted()) {
        <p role="status">Аккаунт и связанные записи удалены.</p>
        <a routerLink="/login">На страницу входа</a>
      } @else {
        <p>При удалении аккаунта исчезнут все твои карты, операции, переводы, вклады, категории и изображения.
          Восстановить их через приложение нельзя.</p>
        @if (api.session(); as session) {
          <p>{{ session.user.email }}</p>
          <form class="stacked-form" (ngSubmit)="submit()">
            <label>Текущий пароль
              <input name="password" type="password" autocomplete="current-password" [(ngModel)]="password" required>
            </label>
            <label class="confirm-deletion">
              <input name="confirm" type="checkbox" [(ngModel)]="confirm">
              Подтверждаю удаление аккаунта и записей
            </label>
            @if (error()) { <p class="alert" role="alert">{{ error() }}</p> }
            <button class="button danger" type="submit" [disabled]="busy() || !confirm || !password">
              {{ busy() ? 'Удаляем…' : 'Удалить аккаунт' }}
            </button>
          </form>
        } @else {
          <a class="button primary" routerLink="/login" [queryParams]="{ deleteAccount: 'true' }">Войти для удаления аккаунта</a>
        }
        <p><a routerLink="/privacy">Политика конфиденциальности</a></p>
      }
    </main>
  `,
})
export class DeleteAccountPage {
  readonly api = inject(Api);
  private readonly alerts = inject(CardAlerts);
  readonly busy = signal(false);
  readonly deleted = signal(false);
  readonly error = signal('');
  password = '';
  confirm = false;

  async submit() {
    if (this.busy() || !this.confirm || !this.password) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.api.deleteAccount(this.password);
      this.deleted.set(true);
      void this.alerts.sync();
    } catch (error) {
      this.error.set(error instanceof HttpErrorResponse && error.status === 403 ? 'Пароль не подошёл.' : errorMessage(error));
    } finally {
      this.password = '';
      this.busy.set(false);
    }
  }
}
