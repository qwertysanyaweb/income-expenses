package uz.saldo;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/transfers")
class TransferController {
    private static final String COLUMNS = """
            id, kind, from_card_id, to_card_id, from_card_name, to_card_name, counterparty,
            amount, fee_percent, fee, currency, occurred_on
            """;
    private final JdbcClient db;
    private final CardLedger ledger;

    TransferController(JdbcClient db, CardLedger ledger) {
        this.db = db;
        this.ledger = ledger;
    }

    enum Kind { INTERNAL, OUTGOING, INCOMING }

    record Input(@NotNull UUID id, @NotNull Kind kind, UUID fromCardId, UUID toCardId,
                 @Size(max = 100) String counterparty,
                 @NotNull @Positive @Digits(integer = 16, fraction = 2) BigDecimal amount,
                 @NotNull @DecimalMin("0") @DecimalMax("100") @Digits(integer = 3, fraction = 4) BigDecimal feePercent,
                 @NotNull @Pattern(regexp = "[A-Z]{3}") String currency, @NotNull LocalDate occurredOn) {}

    record Transfer(UUID id, Kind kind, UUID fromCardId, UUID toCardId, String fromCardName, String toCardName,
                    String counterparty, BigDecimal amount, BigDecimal feePercent, BigDecimal fee,
                    String currency, LocalDate occurredOn) {
        boolean matches(Input input, String name) {
            return kind == input.kind() && Objects.equals(fromCardId, input.fromCardId())
                    && Objects.equals(toCardId, input.toCardId()) && Objects.equals(counterparty, name)
                    && amount.compareTo(input.amount()) == 0 && feePercent.compareTo(input.feePercent()) == 0
                    && currency.equals(input.currency()) && occurredOn.equals(input.occurredOn());
        }
    }

    record CardAccount(String name, BigDecimal balance, boolean frozen) {}

    @GetMapping
    OwnedQuery.Page<Transfer> list(@AuthenticationPrincipal Jwt jwt,
                                  @RequestParam(required = false) Kind kind,
                                  @RequestParam(required = false) String currency,
                                  @RequestParam(defaultValue = "occurredOn") String sort,
                                  @RequestParam(defaultValue = "desc") String direction,
                                  @RequestParam(defaultValue = "0") int page,
                                  @RequestParam(defaultValue = "20") int size) {
        return new OwnedQuery("transfers", jwt).filter("kind =", kind == null ? null : kind.name())
                .filter("currency =", currency).page(db, COLUMNS, Transfer.class,
                        Map.of("occurredOn", "occurred_on", "amount", "amount", "fee", "fee"),
                        sort, direction, page, size);
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    public Transfer create(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody Input input) {
        UUID owner = OwnedQuery.owner(jwt);
        ledger.lock(owner);
        String counterparty = input.counterparty() == null ? null : input.counterparty().strip();
        var previous = db.sql("SELECT " + COLUMNS + " FROM transfers WHERE id = :id AND user_id = :owner")
                .param("id", input.id()).param("owner", owner).query(Transfer.class).optional();
        if (previous.isPresent()) {
            if (previous.get().matches(input, counterparty)) return previous.get();
            throw new ApiException(HttpStatus.CONFLICT, "Transfer identifier already used");
        }
        validateSides(input, counterparty);

        CardAccount source = input.fromCardId() == null ? null : card(owner, input.fromCardId(), input.currency());
        CardAccount destination = input.toCardId() == null ? null : card(owner, input.toCardId(), input.currency());
        BigDecimal fee = input.amount().multiply(input.feePercent()).movePointLeft(2).setScale(2, RoundingMode.HALF_UP);
        if (source != null && input.amount().add(fee).compareTo(source.balance()) > 0) {
            throw ApiException.badRequest("Insufficient card balance");
        }
        var transfer = new Transfer(input.id(), input.kind(), input.fromCardId(), input.toCardId(),
                source == null ? null : source.name(), destination == null ? null : destination.name(),
                counterparty, input.amount(), input.feePercent(), fee, input.currency(), input.occurredOn());
        db.sql("""
                INSERT INTO transfers (id, user_id, kind, from_card_id, to_card_id, from_card_name, to_card_name,
                    counterparty, amount, fee_percent, fee, currency, occurred_on)
                VALUES (:id, :owner, :kind, :from, :to, :fromName, :toName, :party, :amount, :percent, :fee, :currency, :date)
                """).param("id", transfer.id()).param("owner", owner).param("kind", transfer.kind().name())
                .param("from", transfer.fromCardId()).param("to", transfer.toCardId())
                .param("fromName", transfer.fromCardName()).param("toName", transfer.toCardName())
                .param("party", transfer.counterparty()).param("amount", transfer.amount())
                .param("percent", transfer.feePercent()).param("fee", fee).param("currency", transfer.currency())
                .param("date", transfer.occurredOn()).update();

        boolean internal = transfer.kind() == Kind.INTERNAL;
        String description = internal ? "Перевод между своими картами" : "Перевод · " + counterparty;
        if (source != null) entry(owner, transfer, transfer.fromCardId(), EntryController.Kind.EXPENSE, transfer.amount(), description, internal);
        if (destination != null) entry(owner, transfer, transfer.toCardId(), EntryController.Kind.INCOME, transfer.amount(), description, internal);
        if (fee.signum() > 0) {
            UUID feeCard = source == null ? transfer.toCardId() : transfer.fromCardId();
            entry(owner, transfer, feeCard, EntryController.Kind.EXPENSE, fee, "Комиссия за перевод", false);
        }
        return transfer;
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Transactional
    public void delete(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        UUID owner = OwnedQuery.owner(jwt);
        ledger.lock(owner);
        if (db.sql("DELETE FROM transfers WHERE id = :id AND user_id = :owner")
                .param("id", id).param("owner", owner).update() == 0) throw ApiException.notFound();
    }

    private CardAccount card(UUID owner, UUID id, String currency) {
        var card = db.sql("""
                SELECT name, balance, frozen FROM card_balances WHERE id = :id AND user_id = :owner AND currency = :currency
                """).param("id", id).param("owner", owner).param("currency", currency)
                .query(CardAccount.class).optional()
                .orElseThrow(() -> ApiException.badRequest("Choose your card in the operation currency"));
        if (card.frozen()) throw ApiException.badRequest("Card is frozen");
        return card;
    }

    private static void validateSides(Input input, String party) {
        boolean hasParty = party != null && !party.isBlank();
        boolean valid = switch (input.kind()) {
            case INTERNAL -> input.fromCardId() != null && input.toCardId() != null
                    && !input.fromCardId().equals(input.toCardId()) && party == null;
            case OUTGOING -> input.fromCardId() != null && input.toCardId() == null && hasParty;
            case INCOMING -> input.fromCardId() == null && input.toCardId() != null && hasParty;
        };
        if (!valid) throw ApiException.badRequest("Choose valid transfer participants");
    }

    private void entry(UUID owner, Transfer transfer, UUID card, EntryController.Kind kind, BigDecimal amount,
                       String description, boolean exclude) {
        UUID category = ledger.category(owner, kind, "P2P");
        db.sql("""
                INSERT INTO entries (id, user_id, kind, category_id, card_id, amount, currency, occurred_on,
                    description, transfer_id, exclude_from_totals)
                VALUES (:id, :owner, :kind, :category, :card, :amount, :currency, :date, :description, :transfer, :exclude)
                """).param("id", UUID.randomUUID()).param("owner", owner).param("kind", kind.name())
                .param("category", category).param("card", card).param("amount", amount)
                .param("currency", transfer.currency()).param("date", transfer.occurredOn())
                .param("description", description).param("transfer", transfer.id()).param("exclude", exclude).update();
    }
}
