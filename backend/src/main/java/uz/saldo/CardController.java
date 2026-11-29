package uz.saldo;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;
import org.springframework.transaction.annotation.Transactional;

@RestController
@RequestMapping("/api/cards")
class CardController {
    private static final String COLUMNS = "id, name, currency, initial_balance, balance, expires_on, frozen";
    private final JdbcClient db;

    private final CardLedger ledger;

    CardController(JdbcClient db, CardLedger ledger) {
        this.db = db;
        this.ledger = ledger;
    }

    record Input(@NotBlank @Size(max = 100) String name,
                 @NotNull @Pattern(regexp = "[A-Z]{3}") String currency,
                 @NotNull @Digits(integer = 16, fraction = 2) BigDecimal initialBalance, LocalDate expiresOn) {}

    record Card(UUID id, String name, String currency, BigDecimal initialBalance, BigDecimal balance,
                LocalDate expiresOn, boolean frozen) {}

    record Expiry(LocalDate expiresOn) {}
    record Status(@NotNull Boolean frozen) {}

    record AdjustmentInput(@NotNull UUID id,
                           @NotNull @Digits(integer = 16, fraction = 2) BigDecimal amount,
                           @Size(max = 500) String note) {}

    record Adjustment(UUID id, BigDecimal amount, String note, OffsetDateTime createdAt) {}

    @GetMapping
    OwnedQuery.Page<Card> list(@AuthenticationPrincipal Jwt jwt,
                              @RequestParam(required = false) String currency,
                              @RequestParam(required = false) Boolean frozen,
                              @RequestParam(defaultValue = "name") String sort,
                              @RequestParam(defaultValue = "asc") String direction,
                              @RequestParam(defaultValue = "0") int page,
                              @RequestParam(defaultValue = "20") int size) {
        return new OwnedQuery("card_balances", jwt).filter("currency =", currency).filter("frozen =", frozen)
                .page(db, COLUMNS, Card.class, Map.of("name", "lower(name)", "currency", "currency",
                        "balance", "balance", "expiresOn", "expires_on"), sort, direction, page, size);
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    Card create(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody Input input) {
        validateExpiry(input.expiresOn());
        var initial = input.initialBalance();
        var card = new Card(UUID.randomUUID(), input.name().strip(), input.currency(), initial, initial, input.expiresOn(), false);
        db.sql("""
                INSERT INTO cards (id, user_id, name, currency, initial_balance, expires_on)
                VALUES (:id, :owner, :name, :currency, :balance, :expires)
                """).param("id", card.id()).param("owner", OwnedQuery.owner(jwt)).param("name", card.name())
                .param("currency", card.currency()).param("balance", initial).param("expires", input.expiresOn()).update();
        return card;
    }

    @GetMapping("/{id}")
    Card get(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return db.sql("SELECT " + COLUMNS + " FROM card_balances WHERE id = :id AND user_id = :owner")
                .param("id", id).param("owner", OwnedQuery.owner(jwt))
                .query(Card.class).optional().orElseThrow(ApiException::notFound);
    }

    @PutMapping("/{id}/expiry")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void setExpiry(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id, @RequestBody Expiry input) {
        validateExpiry(input.expiresOn());
        int updated = db.sql("UPDATE cards SET expires_on = :date WHERE id = :id AND user_id = :owner")
                .param("date", input.expiresOn()).param("id", id).param("owner", OwnedQuery.owner(jwt)).update();
        if (updated == 0) throw ApiException.notFound();
    }

    @PutMapping("/{id}/status")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Transactional
    public void setStatus(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id, @Valid @RequestBody Status input) {
        UUID owner = OwnedQuery.owner(jwt);
        ledger.lock(owner);
        int updated = db.sql("UPDATE cards SET frozen = :frozen WHERE id = :id AND user_id = :owner")
                .param("frozen", input.frozen()).param("id", id).param("owner", owner).update();
        if (updated == 0) throw ApiException.notFound();
    }

    private static void validateExpiry(LocalDate expiry) {
        if (expiry != null && (expiry.getYear() < 1 || expiry.getYear() > 9999)) {
            throw ApiException.badRequest("Invalid card expiry date");
        }
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Transactional
    public void delete(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        UUID owner = OwnedQuery.owner(jwt);
        ledger.lock(owner);
        if (db.sql("DELETE FROM cards WHERE id = :id AND user_id = :owner")
                .param("id", id).param("owner", owner).update() == 0) {
            throw ApiException.notFound();
        }
    }

    @GetMapping("/{id}/adjustments")
    OwnedQuery.Page<Adjustment> adjustments(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                          @RequestParam(defaultValue = "0") int page,
                                          @RequestParam(defaultValue = "20") int size) {
        requireCard(jwt, id);
        return new OwnedQuery("""
                (SELECT a.id, a.card_id, a.amount, a.note, a.created_at, c.user_id
                 FROM card_adjustments a JOIN cards c ON c.id = a.card_id) AS owned_adjustments
                """, jwt).filter("card_id =", id)
                .page(db, "id, amount, note, created_at", Adjustment.class,
                        Map.of("createdAt", "created_at"), "createdAt", "desc", page, size);
    }

    @PostMapping("/{id}/adjustments")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    public Adjustment adjust(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                      @Valid @RequestBody AdjustmentInput input) {
        ledger.lock(OwnedQuery.owner(jwt));
        requireCard(jwt, id);
        if (input.amount().signum() == 0) {
            throw ApiException.badRequest("Adjustment must be nonzero");
        }
        String note = input.note() == null || input.note().isBlank() ? null : input.note().strip();
        db.sql("""
                INSERT INTO card_adjustments (id, card_id, amount, note) VALUES (:id, :card, :amount, :note)
                ON CONFLICT (id) DO NOTHING
                """).param("id", input.id()).param("card", id).param("amount", input.amount()).param("note", note)
                .update();
        var saved = db.sql("""
                SELECT id, amount, note, created_at FROM card_adjustments WHERE id = :id AND card_id = :card
                """).param("id", input.id()).param("card", id).query(Adjustment.class).optional();
        return saved.filter(row -> row.amount().compareTo(input.amount()) == 0 && java.util.Objects.equals(row.note(), note))
                .orElseThrow(() -> new ApiException(HttpStatus.CONFLICT, "Adjustment identifier already used"));
    }

    private void requireCard(Jwt jwt, UUID id) {
        if (!db.sql("SELECT EXISTS(SELECT 1 FROM cards WHERE id = :id AND user_id = :owner)")
                .param("id", id).param("owner", OwnedQuery.owner(jwt)).query(Boolean.class).single()) {
            throw ApiException.notFound();
        }
    }
}
