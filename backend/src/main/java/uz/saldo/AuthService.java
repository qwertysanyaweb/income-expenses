package uz.saldo;

import static uz.saldo.AuthController.*;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.Locale;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class AuthService {
    private static final long ACCESS_SECONDS = 900;
    private static final long REFRESH_SECONDS = 30 * 24 * 3600;
    private final JdbcClient db;
    private final PasswordEncoder passwords;
    private final JwtEncoder jwt;
    private final SecureRandom random = new SecureRandom();
    private final String fallbackHash;
    private final EmailService email;

    AuthService(JdbcClient db, PasswordEncoder passwords, JwtEncoder jwt, EmailService email) {
        this.db = db;
        this.passwords = passwords;
        this.jwt = jwt;
        this.email = email;
        this.fallbackHash = passwords.encode(UUID.randomUUID().toString());
    }

    @Transactional
    public RegistrationPending register(Registration request) {
        validatePasswordLength(request.password());
        var user = new User(UUID.randomUUID(), normalize(request.email()), request.fullName().strip());
        int inserted = db.sql("""
                INSERT INTO users (id, email, full_name, password_hash) VALUES (:id, :email, :name, :hash)
                ON CONFLICT (email) DO NOTHING
                """).param("id", user.id()).param("email", user.email()).param("name", user.fullName())
                .param("hash", passwords.encode(request.password())).update();
        if (inserted == 0) {
            throw new ApiException(HttpStatus.CONFLICT, "Email is already registered");
        }
        sendVerification(user);
        return new RegistrationPending(user.email(), true);
    }

    record Account(UUID id, String email, String fullName, String passwordHash, OffsetDateTime emailVerifiedAt) {
        User user() {
            return new User(id, email, fullName);
        }

        boolean verified() {
            return emailVerifiedAt != null;
        }
    }

    @Transactional
    public void resendVerification(Credentials request) {
        Account account = authenticate(request, true);
        if (!account.verified()) {
            sendVerification(account.user());
        }
    }

    @Transactional
    public boolean verifyEmail(String token) {
        String hash = digest(token);
        var owner = db.sql("""
                SELECT u.id FROM users u JOIN email_verifications v ON v.user_id = u.id
                WHERE v.token_hash = :hash AND v.expires_at > now() AND u.email_verified_at IS NULL
                FOR UPDATE OF u
                """).param("hash", hash).query(UUID.class).optional();
        if (owner.isEmpty()) {
            return false;
        }
        int deleted = db.sql("""
                DELETE FROM email_verifications WHERE user_id = :id AND token_hash = :hash AND expires_at > now()
                """).param("id", owner.get()).param("hash", hash).update();
        if (deleted == 0) {
            return false;
        }
        db.sql("UPDATE users SET email_verified_at = now() WHERE id = :id").param("id", owner.get()).update();
        return true;
    }

    private void sendVerification(User user) {
        String token = newToken();
        int written = db.sql("""
                INSERT INTO email_verifications (user_id, token_hash, sent_at, expires_at)
                VALUES (:id, :hash, now(), now() + interval '24 hours')
                ON CONFLICT (user_id) DO UPDATE
                    SET token_hash = EXCLUDED.token_hash, sent_at = EXCLUDED.sent_at, expires_at = EXCLUDED.expires_at
                    WHERE email_verifications.sent_at <= now() - interval '1 minute'
                """).param("id", user.id()).param("hash", digest(token)).update();
        if (written == 0) {
            throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, "Wait one minute before requesting another email");
        }
        email.sendVerification(user.email(), user.fullName(), token);
    }

    @Transactional
    public Tokens login(Credentials request) {
        Account account = authenticate(request, false);
        if (!account.verified()) {
            throw new ApiException(HttpStatus.FORBIDDEN, "Email is not verified");
        }
        return issue(account.user());
    }

    private Account authenticate(Credentials request, boolean lock) {
        validatePasswordLength(request.password());
        String sql = """
                SELECT id, email, full_name, password_hash, email_verified_at FROM users WHERE email = :email
                """;
        var account = db.sql(lock ? sql + " FOR UPDATE" : sql)
                .param("email", normalize(request.email())).query(Account.class).optional();
        String hash = account.map(Account::passwordHash).orElse(fallbackHash);
        if (!passwords.matches(request.password(), hash) || account.isEmpty()) {
            throw ApiException.unauthorized();
        }
        return account.get();
    }

    @Transactional
    public Tokens refresh(String token) {
        var owner = db.sql("""
                DELETE FROM refresh_tokens WHERE token_hash = :hash AND expires_at > now() RETURNING user_id
                """).param("hash", digest(token)).query(UUID.class).optional()
                .orElseThrow(ApiException::unauthorized);
        return issue(user(owner));
    }

    void logout(String token) {
        db.sql("DELETE FROM refresh_tokens WHERE token_hash = :hash").param("hash", digest(token)).update();
    }

    @Scheduled(fixedDelay = 3_600_000)
    void pruneExpiredTokens() {
        db.sql("DELETE FROM refresh_tokens WHERE expires_at <= now()").update();
        db.sql("DELETE FROM email_verifications WHERE expires_at <= now()").update();
    }

    User user(UUID id) {
        return db.sql("SELECT id, email, full_name FROM users WHERE id = :id AND email_verified_at IS NOT NULL").param("id", id)
                .query(User.class).optional().orElseThrow(ApiException::unauthorized);
    }

    private Tokens issue(User user) {
        Instant now = Instant.now();
        var claims = JwtClaimsSet.builder().issuer(SecurityConfig.ISSUER).subject(user.id().toString())
                .id(UUID.randomUUID().toString()).issuedAt(now).expiresAt(now.plusSeconds(ACCESS_SECONDS)).build();
        String access = jwt.encode(JwtEncoderParameters.from(JwsHeader.with(MacAlgorithm.HS256).build(), claims))
                .getTokenValue();
        String refresh = newToken();
        db.sql("INSERT INTO refresh_tokens VALUES (:hash, :owner, :expires)")
                .param("hash", digest(refresh)).param("owner", user.id())
                .param("expires", OffsetDateTime.ofInstant(now.plusSeconds(REFRESH_SECONDS), ZoneOffset.UTC)).update();
        return new Tokens(access, refresh, "Bearer", ACCESS_SECONDS, REFRESH_SECONDS, user);
    }

    private String newToken() {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private static String normalize(String email) {
        return email.toLowerCase(Locale.ROOT);
    }

    private static void validatePasswordLength(String password) {
        if (password.getBytes(StandardCharsets.UTF_8).length > 72) {
            throw ApiException.badRequest("password must contain at most 72 UTF-8 bytes");
        }
    }

    private static String digest(String token) {
        try {
            return Base64.getEncoder().encodeToString(
                    MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.US_ASCII)));
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException(exception);
        }
    }
}
