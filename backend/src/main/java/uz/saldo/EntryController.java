package uz.saldo;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;
import org.springframework.transaction.annotation.Transactional;

@RestController
@RequestMapping("/api/entries")
class EntryController {
    private static final String COLUMNS = "id, kind, category_id, card_id, amount, currency, occurred_on, description, transfer_id, exclude_from_totals";
    private static final Map<String, String> SORT = Map.of("occurredOn", "occurred_on", "amount", "amount",
            "kind", "kind", "currency", "currency", "description", "description");
    private final JdbcClient db;

    private final CardLedger ledger;

    EntryController(JdbcClient db, CardLedger ledger) {
        this.db = db;
        this.ledger = ledger;
    }

    enum Kind { INCOME, EXPENSE }

    record Input(@NotNull Kind kind, UUID categoryId, UUID cardId,
                 @NotNull @Positive @Digits(integer = 16, fraction = 2) BigDecimal amount,
                 @NotNull @Pattern(regexp = "[A-Z]{3}") String currency,
                 @NotNull LocalDate occurredOn, @Size(max = 500) String description) {}

    record Entry(UUID id, Kind kind, UUID categoryId, UUID cardId, BigDecimal amount, String currency,
                 LocalDate occurredOn, String description, UUID transferId, boolean excludeFromTotals) {}

    @GetMapping
    OwnedQuery.Page<Entry> list(@AuthenticationPrincipal Jwt jwt,
                                @RequestParam(required = false) Kind kind,
                                @RequestParam(required = false) UUID categoryId,
                                @RequestParam(required = false) UUID cardId,
                                @RequestParam(required = false) Boolean excludeFromTotals,
                                @RequestParam(required = false) String currency,
                                @RequestParam(required = false) LocalDate from,
                                @RequestParam(required = false) LocalDate to,
                                @RequestParam(required = false) BigDecimal minAmount,
                                @RequestParam(required = false) BigDecimal maxAmount,
                                @RequestParam(defaultValue = "occurredOn") String sort,
                                @RequestParam(defaultValue = "desc") String direction,
                                @RequestParam(defaultValue = "0") int page,
                                @RequestParam(defaultValue = "20") int size) {
        return new OwnedQuery("entries", jwt).filter("kind =", kind == null ? null : kind.name())
                .filter("category_id =", categoryId).filter("card_id =", cardId).filter("currency =", currency)
                .filter("occurred_on >=", from).filter("occurred_on <=", to)
                .filter("exclude_from_totals =", excludeFromTotals).filter("amount >=", minAmount).filter("amount <=", maxAmount)
                .tieBreaker("occurredOn".equals(sort) ? "created_at" : null)
                .page(db, COLUMNS, Entry.class, SORT, sort, direction, page, size);
    }

    @GetMapping("/{id}")
    Entry get(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return db.sql("SELECT " + COLUMNS + " FROM entries WHERE id = :id AND user_id = :owner")
                .param("id", id).param("owner", OwnedQuery.owner(jwt))
                .query(Entry.class).optional().orElseThrow(ApiException::notFound);
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    public Entry create(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody Input input) {
        return save("""
                INSERT INTO entries (id, user_id, kind, category_id, card_id, amount, currency, occurred_on, description)
                VALUES (:id, :owner, :kind, :category, :card, :amount, :currency, :date, :description)
                """, OwnedQuery.owner(jwt), UUID.randomUUID(), input);
    }

    @PutMapping("/{id}")
    @Transactional
    public Entry update(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id, @Valid @RequestBody Input input) {
        UUID owner = OwnedQuery.owner(jwt);
        ledger.lock(owner);
        ledger.requireUnlinkedEntry(owner, id);
        return save("""
                UPDATE entries SET kind = :kind, category_id = :category, card_id = :card, amount = :amount,
                    currency = :currency, occurred_on = :date, description = :description
                WHERE id = :id AND user_id = :owner
                """, OwnedQuery.owner(jwt), id, input);
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Transactional
    public void delete(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        UUID owner = OwnedQuery.owner(jwt);
        ledger.lock(owner);
        ledger.requireUnlinkedEntry(owner, id);
        int deleted = db.sql("DELETE FROM entries WHERE id = :id AND user_id = :owner")
                .param("id", id).param("owner", OwnedQuery.owner(jwt)).update();
        if (deleted == 0) {
            throw ApiException.notFound();
        }
    }

    private Entry save(String sql, UUID owner, UUID id, Input input) {
        if (input.cardId() != null) ledger.lock(owner);
        if (input.categoryId() != null) {
            boolean exists = db.sql("""
                    SELECT EXISTS(SELECT 1 FROM categories WHERE id = :id AND user_id = :owner AND kind = :kind)
                    """).param("id", input.categoryId()).param("owner", owner)
                    .param("kind", input.kind().name()).query(Boolean.class).single();
            if (!exists) {
                throw ApiException.badRequest("Category must belong to the user and match the entry kind");
            }
        }
        if (input.cardId() != null) {
            ledger.requireActive(owner, input.cardId(), input.currency());
        }
        return db.sql(sql + " RETURNING " + COLUMNS).param("id", id).param("owner", owner)
                .param("kind", input.kind().name()).param("category", input.categoryId())
                .param("card", input.cardId()).param("amount", input.amount()).param("currency", input.currency())
                .param("date", input.occurredOn()).param("description", input.description())
                .query(Entry.class).optional().orElseThrow(ApiException::notFound);
    }
}
