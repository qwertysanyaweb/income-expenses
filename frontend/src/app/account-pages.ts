import { HttpErrorResponse } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Api, errorMessage } from './api';
import { CardAlerts } from './card-alerts';
import { GoogleButton } from './google-button';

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
      <p>При входе через Google Saldo получает подтверждённый e-mail, имя и идентификатор аккаунта Google.
        Они используются для входа и связи с аккаунтом Saldo. Приложение не получает доступ к почте или файлам Google.</p>
      <h2>Хранение и защита</h2>
      <p>Данные передаются по HTTPS и хранятся в аккаунте, пока вы его используете. Пароли хранятся в виде хешей.
        Android хранит данные сеанса в защищённом хранилище устройства.</p>
      <h2>Удаление аккаунта</h2>
      <p>На странице <a routerLink="/delete-account">«Удаление аккаунта»</a> можно удалить аккаунт и связанные записи из
        рабочей базы. Для подтверждения потребуются вход и пароль или повторное подтверждение через Google. Копии, ранее созданные хостингом,
        могут сохраняться до окончания срока их хранения.</p>
      <p>Вопросы о данных и конфиденциальности можно отправить на <a href="mailto:saldo@weblandgroup.com">saldo@weblandgroup.com</a>.</p>
    </main>
  `,
})
export class PrivacyPage {}

@Component({
  imports: [FormsModule, RouterLink, GoogleButton],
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
            @if (session.user.passwordRequired !== false) {
              <label>Текущий пароль
                <input name="password" type="password" autocomplete="current-password" [(ngModel)]="password" required>
              </label>
            } @else if (!googleCredential()) {
              <p>Подтверди свою личность через Google перед удалением.</p>
              <saldo-google-button (credential)="googleCredential.set($event)" />
            } @else {
              <p>Подтверждение Google получено.</p>
            }
            <label class="confirm-deletion">
              <input name="confirm" type="checkbox" [(ngModel)]="confirm">
              Подтверждаю удаление аккаунта и записей
            </label>
            @if (error()) { <p class="alert" role="alert">{{ error() }}</p> }
            <button class="button danger" type="submit" [disabled]="busy() || !confirm || (!password && !googleCredential())">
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
  readonly googleCredential = signal('');
  password = '';
  confirm = false;

  async submit() {
    const credential = this.googleCredential();
    if (this.busy() || !this.confirm || (!this.password && !credential)) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.api.deleteAccount(credential ? { credential } : { password: this.password });
      this.deleted.set(true);
      void this.alerts.sync();
    } catch (error) {
      this.error.set(error instanceof HttpErrorResponse && error.status === 403
        ? credential ? 'Аккаунт Google не совпадает.' : 'Пароль не подошёл.'
        : errorMessage(error));
    } finally {
      this.password = '';
      this.googleCredential.set('');
      this.busy.set(false);
    }
  }
}
