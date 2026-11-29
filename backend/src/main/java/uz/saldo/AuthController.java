package uz.saldo;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.util.UUID;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/auth")
class AuthController {
    private static final String TOKEN_FORMAT = "[A-Za-z0-9_-]{43}";
    private static final java.util.regex.Pattern VERIFICATION_TOKEN = java.util.regex.Pattern.compile(TOKEN_FORMAT);
    private final AuthService auth;

    AuthController(AuthService auth) {
        this.auth = auth;
    }

    record Registration(@NotBlank @Email @Size(max = 254) String email,
                        @NotBlank @Size(min = 8, max = 72) String password,
                        @NotBlank @Size(max = 160) String fullName) {}
    record Credentials(@NotBlank @Email @Size(max = 254) String email,
                       @NotBlank @Size(min = 8, max = 72) String password) {}
    record Refresh(@NotNull @Pattern(regexp = TOKEN_FORMAT) String refreshToken) {}
    record User(UUID id, String email, String fullName) {}
    record RegistrationPending(String email, boolean verificationRequired) {}
    record Tokens(String accessToken, String refreshToken, String tokenType,
                  long expiresIn, long refreshExpiresIn, User user) {}

    @PostMapping("/register")
    @ResponseStatus(HttpStatus.CREATED)
    RegistrationPending register(@Valid @RequestBody Registration request) {
        return auth.register(request);
    }

    @PostMapping("/resend-verification")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void resendVerification(@Valid @RequestBody Credentials request) {
        auth.resendVerification(request);
    }

    @GetMapping(value = "/verify-email", produces = MediaType.TEXT_HTML_VALUE)
    ResponseEntity<String> verificationPage(@RequestParam(defaultValue = "") String token) {
        if (!VERIFICATION_TOKEN.matcher(token).matches()) {
            return invalidLink();
        }
        return page(HttpStatus.OK, "Подтверждение e-mail", """
                <p>Подтвердите адрес, чтобы войти в Saldo.</p>
                <form method="post" action="verify-email">
                  <input type="hidden" name="token" value="%s">
                  <button type="submit">Подтвердить e-mail</button>
                </form>
                """.formatted(token));
    }

    @PostMapping(value = "/verify-email", consumes = MediaType.APPLICATION_FORM_URLENCODED_VALUE,
            produces = MediaType.TEXT_HTML_VALUE)
    ResponseEntity<String> verifyEmail(@RequestParam(defaultValue = "") String token) {
        if (!VERIFICATION_TOKEN.matcher(token).matches() || !auth.verifyEmail(token)) {
            return invalidLink();
        }
        return page(HttpStatus.OK, "E-mail подтверждён", "<p>Теперь можно войти в Saldo.</p>");
    }

    private static ResponseEntity<String> invalidLink() {
        return page(HttpStatus.BAD_REQUEST, "Ссылка недействительна",
                "<p>Срок ссылки истёк или она уже была использована. При необходимости запросите новое письмо.</p>");
    }

    private static ResponseEntity<String> page(HttpStatus status, String title, String content) {
        return ResponseEntity.status(status).contentType(MediaType.parseMediaType("text/html;charset=UTF-8"))
                .cacheControl(CacheControl.noStore()).header("Referrer-Policy", "no-referrer")
                .header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'")
                .body("""
                        <!doctype html>
                        <html lang="ru">
                        <meta charset="utf-8">
                        <meta name="viewport" content="width=device-width, initial-scale=1">
                        <title>%s · Saldo</title>
                        <style>
                          body { margin: 0; background: #eef4f1; color: #16372c; font: 16px/1.5 system-ui, sans-serif; }
                          main { max-width: 32rem; margin: 3rem auto; padding: 2rem; background: white; border-radius: 1rem; }
                          button { background: #075b42; color: white; padding: .7rem 1rem; border: 0;
                                   border-radius: .5rem; font: inherit; cursor: pointer; }
                          @media (max-width: 40rem) { main { margin: 1rem; } }
                        </style>
                        <main><strong>Saldo</strong><h1>%s</h1>%s</main>
                        </html>
                        """.formatted(title, title, content));
    }

    @PostMapping("/login")
    Tokens login(@Valid @RequestBody Credentials request) {
        return auth.login(request);
    }

    @PostMapping("/refresh")
    Tokens refresh(@Valid @RequestBody Refresh request) {
        return auth.refresh(request.refreshToken());
    }

    @PostMapping("/logout")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void logout(@Valid @RequestBody Refresh request) {
        auth.logout(request.refreshToken());
    }

    @GetMapping("/me")
    User me(@AuthenticationPrincipal Jwt jwt) {
        return auth.user(UUID.fromString(jwt.getSubject()));
    }
}
