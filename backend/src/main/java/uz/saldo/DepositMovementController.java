package uz.saldo;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/deposits/{id}")
class DepositMovementController {
    private final DepositService deposits;
    private final CardLedger ledger;
    private final JdbcClient db;

    DepositMovementController(DepositService deposits, CardLedger ledger, JdbcClient db) {
        this.deposits = deposits;
        this.ledger = ledger;
        this.db = db;
    }

    enum Kind { WITHDRAWAL, INTEREST }

    record Input(@NotNull Kind kind, @NotNull UUID cardId, @NotNull LocalDate occurredOn,
                 @NotNull @Positive @Digits(integer = 16, fraction = 2) BigDecimal amount) {}

    record Movement(UUID id, Kind kind, BigDecimal amount, LocalDate occurredOn, UUID cardId) {}
    record Balance(BigDecimal principal, BigDecimal interestPaid) {}

    @GetMapping("/balance")
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Balance balance(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                           @RequestParam(required = false) LocalDate asOf) {
        var deposit = deposits.get(OwnedQuery.owner(jwt), id, false);
        LocalDate date = asOf == null ? LocalDate.now(ZoneId.of("Asia/Tashkent")) : asOf;
        return db.sql("""
                SELECT CASE WHEN :date < :start THEN 0 ELSE :principal + coalesce((
                    SELECT sum(amount) FROM deposit_principal_changes WHERE deposit_id = :id AND occurred_on <= :date
                ), 0) END AS principal,
                coalesce((SELECT sum(amount) FROM deposit_movements
                    WHERE deposit_id = :id AND kind = 'INTEREST' AND occurred_on <= :date), 0) AS interest_paid
                """).param("id", id).param("date", date).param("start", deposit.startsOn())
                .param("principal", deposit.principal()).query(Balance.class).single();
    }

    @GetMapping("/movements")
    OwnedQuery.Page<Movement> list(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                   @RequestParam(required = false) Kind kind,
                                   @RequestParam(defaultValue = "0") int page,
                                   @RequestParam(defaultValue = "20") int size) {
        deposits.get(OwnedQuery.owner(jwt), id, false);
        return new OwnedQuery("""
                (SELECT m.id, m.deposit_id, m.kind, m.amount, m.occurred_on, e.card_id, d.user_id
                 FROM deposit_movements m JOIN deposits d ON d.id = m.deposit_id
                 JOIN entries e ON e.id = m.income_entry_id) AS movements
                """, jwt).filter("deposit_id =", id).filter("kind =", kind == null ? null : kind.name())
                .page(db, "id, kind, amount, occurred_on, card_id", Movement.class,
                        Map.of("occurredOn", "occurred_on"), "occurredOn", "desc", page, size);
    }

    @PostMapping("/movements")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    public Movement create(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id, @Valid @RequestBody Input input) {
        UUID owner = OwnedQuery.owner(jwt);
        ledger.lock(owner);
        var deposit = deposits.get(owner, id, true);
        boolean withdrawal = input.kind() == Kind.WITHDRAWAL;
        if (withdrawal && deposit.endsOn() != null) {
            throw ApiException.badRequest("Withdrawals are only available for indefinite deposits");
        }
        if (input.occurredOn().isBefore(deposit.startsOn())
                || (deposit.endsOn() != null && input.occurredOn().isAfter(deposit.endsOn()))) {
            throw ApiException.badRequest("Movement date must fall within deposit term");
        }
        UUID entry = ledger.depositIncome(owner, input.cardId(), input.amount(), deposit.currency(), input.occurredOn(),
                (withdrawal ? "Снятие со вклада: " : "Проценты по вкладу: ") + deposit.name(), withdrawal);
        UUID moveId = UUID.randomUUID();
        db.sql("""
                INSERT INTO deposit_movements (id, deposit_id, kind, amount, occurred_on, income_entry_id)
                VALUES (:id, :deposit, :kind, :amount, :date, :entry)
                """).param("id", moveId).param("deposit", id).param("kind", input.kind().name())
                .param("amount", input.amount()).param("date", input.occurredOn()).param("entry", entry).update();
        if (withdrawal) deposits.requireNonnegativePrincipal(id, deposit.principal());
        return new Movement(moveId, input.kind(), input.amount(), input.occurredOn(), input.cardId());
    }

    @DeleteMapping("/movements/{movementId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Transactional
    public void delete(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id, @PathVariable UUID movementId) {
        UUID owner = OwnedQuery.owner(jwt);
        ledger.lock(owner);
        deposits.get(owner, id, true);
        UUID entry = db.sql("""
                DELETE FROM deposit_movements WHERE deposit_id = :deposit AND id = :id RETURNING income_entry_id
                """).param("deposit", id).param("id", movementId).query(UUID.class).optional()
                .orElseThrow(ApiException::notFound);
        db.sql("DELETE FROM entries WHERE id = :id AND user_id = :owner")
                .param("id", entry).param("owner", owner).update();
    }
}
