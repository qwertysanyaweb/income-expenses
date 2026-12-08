# Вход через Google в Saldo

Пока `GOOGLE_CLIENT_ID` не настроен, Saldo скрывает кнопку Google и продолжает принимать вход по e-mail и паролю.

1. В Google Cloud создайте или выберите проект Saldo. В Google Auth Platform настройте Branding и Audience. Укажите главную страницу и политику конфиденциальности Saldo. В режиме Testing добавьте адреса тестировщиков. Перед общедоступным запуском пройдите проверку бренда в Google Auth Platform.
2. В Clients создайте OAuth-клиент **Web application**. Добавьте `https://saldo.weblandgroup.com` в Authorized JavaScript origins. Веб-интеграция использует кнопку Google Identity Services с callback в JavaScript, поэтому redirect URI для этого потока не требуется.
3. Для Android в том же проекте создайте клиент **Android** для пакета `uz.saldo.mobile`. Укажите SHA-1 сертификата, которым подписан установленный APK. Для локального APK нужен отпечаток debug-сертификата, для версий из Google Play — отпечаток сертификата **App signing key** из Play Console. Если нужны оба варианта, создайте Android-клиент для каждого сертификата.
4. На EraHost импортируйте `backend-node/google-auth.sql` в `webland_saldo` через phpMyAdmin. У пользователя приложения уже есть доступ на чтение и изменение строк в этой базе.
5. В переменных окружения Node.js в cPanel задайте `GOOGLE_CLIENT_ID` со значением ID **веб-клиента** и перезапустите Saldo. Android запрашивает тот же ID как `serverClientId`. Client secret для этой интеграции не используется.
6. Проверьте отдельно новый Google-аккаунт, привязку существующего аккаунта с его паролем, повторный вход и удаление тестового аккаунта.

Saldo запрашивает базовые данные профиля. Сервер проверяет подпись Google, аудиторию, срок действия, подтверждение e-mail и одноразовый nonce. Записи привязываются к стабильному идентификатору Google после создания аккаунта или подтверждения существующего паролем. Поддерживаются адреса Gmail и управляемые аккаунты Google Workspace.

[Google Identity Services](https://developers.google.com/identity/gsi/web/guides/display-button) · [Credential Manager](https://developer.android.com/identity/sign-in/credential-manager-siwg-implementation) · [Проверка ID-токена](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)
