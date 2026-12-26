package uz.saldo;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/deposits")
class DepositController {
    private final DepositService deposits;

    DepositController(DepositService deposits) {
        this.deposits = deposits;
    }

    enum Kind { FIXED, REPLENISHABLE }
    enum Unit { DAY, MONTH, PERIOD }

    record Input(@NotBlank @Size(max = 100) String name, @NotNull Kind kind,
                 @NotNull @Positive @Digits(integer = 16, fraction = 2) BigDecimal principal,
                 @NotNull @Pattern(regexp = "[A-Z]{3}") String currency,
                 @NotNull @DecimalMin("0") @DecimalMax("1000")
                 @Digits(integer = 5, fraction = 4) BigDecimal annualRate,
                 @NotNull LocalDate startsOn, LocalDate endsOn,
                 Unit termUnit, @Positive @Max(36500) Integer termLength, UUID cardId, boolean indefinite) {}

    record Deposit(UUID id, String name, Kind kind, BigDecimal principal, String currency,
                   BigDecimal annualRate, LocalDate startsOn, LocalDate endsOn, boolean fundedFromCard,
                   BigDecimal currentPrincipal) {}

    record TopUpInput(@NotNull @Positive @Digits(integer = 16, fraction = 2) BigDecimal amount,
                      @NotNull LocalDate occurredOn, @NotNull UUID cardId) {}

    record TopUp(UUID id, BigDecimal amount, LocalDate occurredOn, UUID cardId) {}

    record Calculation(LocalDate from, LocalDate to, long days, String currency,
                       BigDecimal openingPrincipal, BigDecimal topUps, BigDecimal withdrawals, BigDecimal interest,
                       BigDecimal closingPrincipal, BigDecimal closingBalance) {}

    @GetMapping
    OwnedQuery.Page<Deposit> list(@AuthenticationPrincipal Jwt jwt, @RequestParam(required = false) Kind kind,
                                  @RequestParam(required = false) String currency,
                                  @RequestParam(required = false) LocalDate activeFrom,
                                  @RequestParam(required = false) LocalDate activeTo,
                                  @RequestParam(required = false) BigDecimal minAnnualRate,
                                  @RequestParam(required = false) BigDecimal maxAnnualRate,
                                  @RequestParam(defaultValue = "startsOn") String sort,
                                  @RequestParam(defaultValue = "desc") String direction,
                                  @RequestParam(defaultValue = "0") int page,
                                  @RequestParam(defaultValue = "20") int size) {
        return new OwnedQuery("deposits", jwt).filter("kind =", kind == null ? null : kind.name())
                .filter("currency =", currency).filter("coalesce(ends_on, 'infinity'::date) >", activeFrom).filter("starts_on <=", activeTo)
                .filter("annual_rate >=", minAnnualRate).filter("annual_rate <=", maxAnnualRate)
                .page(deposits.db(), DepositService.COLUMNS, Deposit.class,
                        Map.of("name", "lower(name)", "kind", "kind", "startsOn", "starts_on",
                                "endsOn", "ends_on", "annualRate", "annual_rate", "principal", "principal",
                                "currentPrincipal", "current_principal", "currency", "currency"), sort, direction, page, size);
    }

    @GetMapping("/{id}")
    Deposit get(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return deposits.get(OwnedQuery.owner(jwt), id, false);
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    Deposit create(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody Input input) {
        return deposits.create(OwnedQuery.owner(jwt), input);
    }

    @PutMapping("/{id}")
    Deposit update(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id, @Valid @RequestBody Input input) {
        return deposits.update(OwnedQuery.owner(jwt), id, input);
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void delete(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        deposits.delete(OwnedQuery.owner(jwt), id);
    }

    record DepositMonth(LocalDate month, LocalDate from, LocalDate to, BigDecimal openingPrincipal,
                        BigDecimal topUps, BigDecimal withdrawals, BigDecimal closingPrincipal,
                        BigDecimal principalChange, BigDecimal interest, BigDecimal movementInterestChange,
                        BigDecimal interestPaid, boolean projected) {}

    @GetMapping("/{id}/monthly")
    List<DepositMonth> monthly(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                               @RequestParam(defaultValue = "12") int months,
                               @RequestParam(required = false) LocalDate through) {
        if (months < 1 || months > 24) {
            throw ApiException.badRequest("months must be between 1 and 24");
        }
        return deposits.monthly(OwnedQuery.owner(jwt), id, months, through);
    }

    @GetMapping("/{id}/calculation")
    Calculation calculate(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                          @RequestParam(defaultValue = "PERIOD") Unit unit,
                          @RequestParam(required = false) LocalDate from,
                          @RequestParam(required = false) LocalDate to) {
        return deposits.calculate(OwnedQuery.owner(jwt), id, unit, from, to);
    }

    @PostMapping("/{id}/top-ups")
    @ResponseStatus(HttpStatus.CREATED)
    TopUp addTopUp(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id, @Valid @RequestBody TopUpInput input) {
        return deposits.addTopUp(OwnedQuery.owner(jwt), id, input);
    }

    @GetMapping("/{id}/top-ups")
    OwnedQuery.Page<TopUp> topUps(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                                 @RequestParam(required = false) LocalDate from,
                                 @RequestParam(required = false) LocalDate to,
                                 @RequestParam(required = false) BigDecimal minAmount,
                                 @RequestParam(required = false) BigDecimal maxAmount,
                                 @RequestParam(defaultValue = "occurredOn") String sort,
                                 @RequestParam(defaultValue = "desc") String direction,
                                 @RequestParam(defaultValue = "0") int page,
                                 @RequestParam(defaultValue = "20") int size) {
        deposits.get(OwnedQuery.owner(jwt), id, false);
        return new OwnedQuery("""
                (SELECT t.id, t.deposit_id, t.amount, t.occurred_on, d.user_id, e.card_id
                 FROM deposit_topups t JOIN deposits d ON d.id = t.deposit_id
                 LEFT JOIN entries e ON e.id = t.expense_entry_id) AS owned_topups
                """, jwt).filter("deposit_id =", id).filter("occurred_on >=", from).filter("occurred_on <=", to)
                .filter("amount >=", minAmount).filter("amount <=", maxAmount)
                .page(deposits.db(), "id, amount, occurred_on, card_id", TopUp.class,
                        Map.of("amount", "amount", "occurredOn", "occurred_on"), sort, direction, page, size);
    }

    @DeleteMapping("/{id}/top-ups/{topUpId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void removeTopUp(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id, @PathVariable UUID topUpId) {
        deposits.removeTopUp(OwnedQuery.owner(jwt), id, topUpId);
    }
}
