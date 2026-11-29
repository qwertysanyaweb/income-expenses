# Saldo

Веб-приложение для учёта личных доходов, расходов и вкладов. Angular 21, Java 21, Spring Boot, PostgreSQL 17 и Flyway.

- `backend/` содержит Java API и миграции базы.
- `frontend/` содержит Angular-интерфейс и конфигурацию Nginx.
- [Документация API](docs/api.md) содержит запросы и ответы для авторизации и контракт остальных ресурсов.

## Запуск в Windows

Откройте PowerShell и убедитесь, что Docker Desktop запущен. Для текущей папки уже создан локальный `.env`. В новой копии проекта блок ниже создаст его при первом запуске.

```powershell
Set-Location D:\Server\dev\income-expenses
if (-not (Test-Path .env)) {
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $jwtBytes = New-Object byte[] 32
        $passwordBytes = New-Object byte[] 24
        $random.GetBytes($jwtBytes)
        $random.GetBytes($passwordBytes)
        $jwtKey = [Convert]::ToBase64String($jwtBytes)
        $databasePassword = [Convert]::ToBase64String($passwordBytes)
    } finally {
        $random.Dispose()
    }
    Set-Content .env -Value @("POSTGRES_PASSWORD=$databasePassword", "JWT_SECRET=$jwtKey", "API_PORT=8080", "COMPOSE_PROFILES=local-mail")
}
docker compose up --build -d
docker compose logs -f api
```

Откройте Angular-интерфейс по адресу http://localhost:4200. Порт интерфейса задаётся через FRONTEND_PORT. Nginx передаёт запросы /api/ бэкенду. Базовый адрес API по умолчанию — `http://localhost:8080/api`. Порт можно указать в `.env` через `API_PORT`. API слушает локальный интерфейс, а PostgreSQL доступен контейнерам внутри сети Compose. Flyway применяет миграции при запуске. Данные, изображения и хеши токенов хранятся в PostgreSQL на постоянном томе.

`docker compose down` останавливает сервисы и сохраняет данные. Для размещения на сервере настройте HTTPS на обратном прокси и направьте трафик на контейнер frontend. Nginx обслуживает Angular и передаёт запросы `/api/` бэкенду. Файл `.env` содержит секреты приложения и исключён из Git.

## Подтверждение почты

В локальном режиме письма открываются в Mailpit по адресу `http://localhost:8025`. В существующей копии добавьте `COMPOSE_PROFILES=local-mail` в `.env`, если этой строки ещё нет. Mailpit принимает письма внутри сети Docker и показывает их в локальном интерфейсе.

На сервере уберите профиль `local-mail` и заполните `PUBLIC_APP_URL`, `MAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD` и параметры защиты SMTP по примеру в `.env.example`. `PUBLIC_APP_URL` должен содержать публичный HTTPS-адрес приложения. Для SMTP с обязательным STARTTLS задайте `SMTP_STARTTLS=true`, для SMTP с TLS при подключении — `SMTP_SSL=true`. Настройки отправки применяются после пересоздания контейнера API.

[Общий HTML-макет письма](backend/src/main/resources/email-layout.html) используется в `EmailService`. Для нового типа письма задайте тему, заголовок, текст, подпись кнопки, ссылку и примечание. Сервис добавляет текстовую версию письма.

## Разработка интерфейса

Для разработки запустите сервисы API, базы и локальной почты, затем запустите Angular CLI. В режиме разработки прокси из frontend/proxy.json направляет запросы к API на порт 8080.

```powershell
docker compose up -d db api mailpit
Set-Location frontend
npm ci
npm start
```

Если контейнер frontend уже слушает порт 4200, остановите его перед запуском Angular CLI или используйте тот же адрес и порт, что указаны в PUBLIC_APP_URL своего окружения. Для проверки production-сборки выполните npm run build.
## Android

Проект Android находится в android и использует тот же API Saldo. [Установка, подключение сервера и сборка APK](docs/android.md).

## Развёртывание на сервере

[Развёртывание Saldo на VDS и обновления из Git](docs/deploy.md).
