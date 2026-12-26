package uz.saldo;

import static uz.saldo.DepositController.*;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.time.temporal.ChronoUnit;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
class DepositService {
    static final String COLUMNS = """
            id, name, kind, principal, currency, annual_rate, starts_on, ends_on,
            opening_entry_id IS NOT NULL AS funded_from_card,
            CASE WHEN starts_on > (now() AT TIME ZONE 'Asia/Tashkent')::date THEN 0
                ELSE principal + coalesce((
                    SELECT sum(amount) FROM deposit_principal_changes
                    WHERE deposit_id = deposits.id AND occurred_on <= (now() AT TIME ZONE 'Asia/Tashkent')::date
                ), 0)
            END AS current_principal
            """;
    private static final LocalDate EARLIEST = LocalDate.of(1, 1, 1);
    private static final LocalDate LATEST = LocalDate.of(9999, 12, 31);
    private final JdbcClient db;

    private final CardLedger ledger;

    DepositService(JdbcClient db, CardLedger ledger) {
        this.db = db;
        this.ledger = ledger;
    }

    JdbcClient db() {
        return db;
    }

    Deposit get(UUID owner, UUID id, boolean lock) {
        String query = "SELECT " + COLUMNS + " FROM deposits WHERE id = :id AND user_id = :owner";
        return db.sql(lock ? query + " FOR UPDATE" : query).param("id", id).param("owner", owner)
                .query(Deposit.class).optional().orElseThrow(ApiException::notFound);
    }

    @Transactional
    public Deposit create(UUID owner, Input input) {
        LocalDate end = endDate(input);
        UUID expense = null;
        if (input.cardId() != null) {
            ledger.lock(owner);
            expense = ledger.depositExpense(owner, input.cardId(), input.principal(), input.currency(),
                    input.startsOn(), "Открытие вклада: " + input.name().strip());
        }
        UUID id = UUID.randomUUID();
        db.sql("""
                INSERT INTO deposits (id, user_id, name, kind, principal, currency, annual_rate, starts_on,
                    ends_on, opening_entry_id)
                VALUES (:id, :owner, :name, :kind, :principal, :currency, :rate, :start, :end, :expense)
                """).param("id", id).param("owner", owner).param("name", input.name().strip())
                .param("kind", input.kind().name()).param("principal", input.principal())
                .param("currency", input.currency()).param("rate", input.annualRate())
                .param("start", input.startsOn()).param("end", end).param("expense", expense).update();
        return get(owner, id, false);
    }

    @Transactional
    public Deposit update(UUID owner, UUID id, Input input) {
        ledger.lock(owner);
        Deposit previous = get(owner, id, true);
        if (input.cardId() != null) {
            throw ApiException.badRequest("A funding card can only be selected when creating a deposit");
        }
        if (!input.startsOn().equals(previous.startsOn()) || !input.currency().equals(previous.currency())
                || input.principal().compareTo(previous.principal()) != 0) {
            if (previous.fundedFromCard()) {
                throw ApiException.badRequest("Opening amount, date and currency are linked to a card expense");
            }
        }
        LocalDate end = endDate(input);
        boolean invalidatesHistory = db.sql("""
                SELECT EXISTS (
                    SELECT 1 FROM deposit_topups WHERE deposit_id = :id
                      AND (:fixed OR :currencyChanged OR occurred_on < :start OR occurred_on >= :end)
                    UNION ALL
                    SELECT 1 FROM deposit_movements WHERE deposit_id = :id
                      AND (:currencyChanged OR occurred_on < :start OR occurred_on > :end
                           OR (kind = 'WITHDRAWAL' AND CAST(:end AS date) IS NOT NULL))
                )
                """).param("id", id).param("fixed", input.kind() == Kind.FIXED)
                .param("currencyChanged", !input.currency().equals(previous.currency()))
                .param("start", input.startsOn()).param("end", end).query(Boolean.class).single();
        if (invalidatesHistory) {
            throw ApiException.badRequest("Existing deposit movements are incompatible with the new terms");
        }
        requireNonnegativePrincipal(id, input.principal());
        return save("""
                UPDATE deposits SET name = :name, kind = :kind, principal = :principal, currency = :currency,
                    annual_rate = :rate, starts_on = :start, ends_on = :end
                WHERE id = :id AND user_id = :owner
                """, owner, id, input, end);
    }

    @Transactional
    public void delete(UUID owner, UUID id) {
        ledger.lock(owner);
        int deleted = db.sql("DELETE FROM deposits WHERE id = :id AND user_id = :owner")
                .param("id", id).param("owner", owner).update();
        if (deleted == 0) {
            throw ApiException.notFound();
        }
    }

    @Transactional
    public TopUp addTopUp(UUID owner, UUID id, TopUpInput input) {
        ledger.lock(owner);
        Deposit deposit = get(owner, id, true);
        if (deposit.kind() != Kind.REPLENISHABLE) {
            throw ApiException.badRequest("Only replenishable deposits accept top-ups");
        }
        if (input.occurredOn().isBefore(deposit.startsOn()) || (deposit.endsOn() != null && !input.occurredOn().isBefore(deposit.endsOn()))) {
            throw ApiException.badRequest("Top-up date must fall within deposit term");
        }
        UUID expense = ledger.depositExpense(owner, input.cardId(), input.amount(), deposit.currency(),
                input.occurredOn(), "Пополнение вклада: " + deposit.name());
        UUID topUp = UUID.randomUUID();
        db.sql("""
                INSERT INTO deposit_topups (id, deposit_id, amount, occurred_on, expense_entry_id)
                VALUES (:id, :deposit, :amount, :date, :expense)
                """).param("id", topUp).param("deposit", id).param("amount", input.amount())
                .param("date", input.occurredOn()).param("expense", expense).update();
        return new TopUp(topUp, input.amount(), input.occurredOn(), input.cardId());
    }

    record RemovedTopUp(UUID expenseEntryId) {}

    @Transactional
    public void removeTopUp(UUID owner, UUID id, UUID topUpId) {
        ledger.lock(owner);
        Deposit deposit = get(owner, id, true);
        var removed = db.sql("""
                DELETE FROM deposit_topups WHERE deposit_id = :deposit AND id = :id RETURNING expense_entry_id
                """).param("deposit", id).param("id", topUpId).query(RemovedTopUp.class)
                .optional().orElseThrow(ApiException::notFound);
        requireNonnegativePrincipal(id, deposit.principal());
        if (removed.expenseEntryId() != null) {
            db.sql("DELETE FROM entries WHERE id = :id AND user_id = :owner")
                    .param("id", removed.expenseEntryId()).param("owner", owner).update();
        }
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Calculation calculate(UUID owner, UUID id, Unit unit, LocalDate from, LocalDate to) {
        Deposit deposit = get(owner, id, false);
        LocalDate start = from == null ? deposit.startsOn() : from;
        if (start.isBefore(deposit.startsOn()) || (deposit.endsOn() != null && !start.isBefore(deposit.endsOn()))) {
            throw ApiException.badRequest("Calculation start must fall within deposit term");
        }
        if (unit != Unit.PERIOD && to != null) {
            throw ApiException.badRequest("to can only be used with PERIOD");
        }
        LocalDate end = switch (unit) {
            case DAY -> start.plusDays(1);
            case MONTH -> start.plusMonths(1);
            case PERIOD -> to != null ? to : defaultCalculationEnd(deposit, start);
        };
        if (deposit.endsOn() != null && end.isAfter(deposit.endsOn()) && unit != Unit.PERIOD) {
            end = deposit.endsOn();
        }
        if (end.isAfter(LATEST) || !end.isAfter(start) || (deposit.endsOn() != null && end.isAfter(deposit.endsOn()))) {
            throw ApiException.badRequest("Calculation end must follow start and be within deposit term");
        }
        return calculateRange(deposit, start, end);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public List<DepositMonth> monthly(UUID owner, UUID id, int months, LocalDate through) {
        Deposit deposit = get(owner, id, false);
        LocalDate today = LocalDate.now(ZoneId.of("Asia/Tashkent"));
        YearMonth last = YearMonth.from(through == null || through.isAfter(today) ? today : through);
        if (deposit.endsOn() != null && last.isAfter(YearMonth.from(deposit.endsOn()))) {
            last = YearMonth.from(deposit.endsOn());
        }
        YearMonth openingMonth = YearMonth.from(deposit.startsOn());
        if (last.isBefore(openingMonth)) return List.of();

        YearMonth first = last.minusMonths(months - 1);
        if (first.isBefore(openingMonth)) first = openingMonth;
        var paidByMonth = new HashMap<LocalDate, BigDecimal>();
        var payments = db.sql("""
                SELECT date_trunc('month', occurred_on)::date AS month, sum(amount) AS amount
                FROM deposit_movements
                WHERE deposit_id = :id AND kind = 'INTEREST'
                  AND occurred_on >= :first AND occurred_on < :end AND occurred_on <= :today
                GROUP BY 1
                """).param("id", id).param("first", first.atDay(1))
                .param("end", last.plusMonths(1).atDay(1)).param("today", today)
                .query(MonthlyPayment.class).list();
        for (MonthlyPayment payment : payments) paidByMonth.put(payment.month(), payment.amount());

        var result = new ArrayList<DepositMonth>();
        for (YearMonth month = last; !month.isBefore(first); month = month.minusMonths(1)) {
            LocalDate monthStart = month.atDay(1);
            LocalDate start = monthStart.isBefore(deposit.startsOn()) ? deposit.startsOn() : monthStart;
            LocalDate end = month.plusMonths(1).atDay(1);
            if (deposit.endsOn() != null && end.isAfter(deposit.endsOn())) end = deposit.endsOn();

            Calculation calc = calculateRange(deposit, start, end);
            BigDecimal baseline = interest(deposit, calc.openingPrincipal().multiply(BigDecimal.valueOf(calc.days())));
            result.add(new DepositMonth(monthStart, start, end, calc.openingPrincipal(), calc.topUps(),
                    calc.withdrawals(), calc.closingPrincipal(), calc.closingPrincipal().subtract(calc.openingPrincipal()),
                    calc.interest(), calc.interest().subtract(baseline),
                    paidByMonth.getOrDefault(monthStart, BigDecimal.ZERO), end.isAfter(today)));
        }
        return result;
    }

    record MonthlyPayment(LocalDate month, BigDecimal amount) {}

    private Calculation calculateRange(Deposit deposit, LocalDate start, LocalDate end) {
        Accrual sums = db.sql("""
                SELECT coalesce(sum(amount) FILTER (WHERE occurred_on < :start), 0) AS previous,
                       coalesce(sum(amount) FILTER (WHERE occurred_on >= :start AND amount > 0), 0) AS top_ups,
                       coalesce(sum(-amount) FILTER (WHERE occurred_on >= :start AND amount < 0), 0) AS withdrawals,
                       coalesce(sum(amount * (:end - greatest(occurred_on, :start))), 0) AS weighted
                FROM deposit_principal_changes WHERE deposit_id = :id AND occurred_on < :end
                """).param("id", deposit.id()).param("start", start).param("end", end).query(Accrual.class).single();
        long days = ChronoUnit.DAYS.between(start, end);
        BigDecimal weightedPrincipal = deposit.principal().multiply(BigDecimal.valueOf(days)).add(sums.weighted());
        BigDecimal interest = interest(deposit, weightedPrincipal);
        BigDecimal opening = deposit.principal().add(sums.previous());
        BigDecimal closing = opening.add(sums.topUps()).subtract(sums.withdrawals());
        return new Calculation(start, end, days, deposit.currency(), opening, sums.topUps(), sums.withdrawals(),
                interest, closing, closing.add(interest));
    }

    private static BigDecimal interest(Deposit deposit, BigDecimal weightedPrincipal) {
        return weightedPrincipal.multiply(deposit.annualRate())
                .divide(BigDecimal.valueOf(36_500), 2, RoundingMode.HALF_UP);
    }

    void requireNonnegativePrincipal(UUID id, BigDecimal initial) {
        BigDecimal minimum = db.sql("""
                SELECT coalesce(min(running), 0) FROM (
                    SELECT sum(sum(amount)) OVER (ORDER BY occurred_on) AS running
                    FROM deposit_principal_changes WHERE deposit_id = :id GROUP BY occurred_on
                ) history
                """).param("id", id).query(BigDecimal.class).single();
        if (initial.add(minimum).signum() < 0) {
            throw ApiException.badRequest("Insufficient deposit principal on the recorded date");
        }
    }

    record Accrual(BigDecimal previous, BigDecimal topUps, BigDecimal withdrawals, BigDecimal weighted) {}

    private Deposit save(String sql, UUID owner, UUID id, Input input, LocalDate end) {
        return db.sql(sql + " RETURNING " + COLUMNS).param("id", id).param("owner", owner)
                .param("name", input.name().strip()).param("kind", input.kind().name())
                .param("principal", input.principal()).param("currency", input.currency())
                .param("rate", input.annualRate()).param("start", input.startsOn()).param("end", end)
                .query(Deposit.class).optional().orElseThrow(ApiException::notFound);
    }

    private static LocalDate defaultCalculationEnd(Deposit deposit, LocalDate start) {
        if (deposit.endsOn() != null) return deposit.endsOn();
        LocalDate today = LocalDate.now(ZoneId.of("Asia/Tashkent"));
        return today.isAfter(start) ? today : start.plusDays(1);
    }

    private static LocalDate endDate(Input input) {
        LocalDate start = input.startsOn();
        if (start.isBefore(EARLIEST) || !start.isBefore(LATEST)) {
            throw ApiException.badRequest("Invalid deposit start date");
        }
        LocalDate end = input.endsOn();
        if (input.indefinite()) {
            if (input.kind() != Kind.REPLENISHABLE || end != null || input.termUnit() != null || input.termLength() != null) {
                throw ApiException.badRequest("An indefinite deposit must be replenishable and have no end date");
            }
            return null;
        }
        if (end == null) {
            if (input.termLength() == null || input.termUnit() == null || input.termUnit() == Unit.PERIOD) {
                throw ApiException.badRequest("Provide endsOn or termLength with DAY or MONTH");
            }
            try {
                end = input.termUnit() == Unit.DAY ? start.plusDays(input.termLength())
                        : start.plusMonths(input.termLength());
            } catch (DateTimeException exception) {
                throw ApiException.badRequest("Invalid deposit term");
            }
        } else if (input.termUnit() != null || input.termLength() != null) {
            throw ApiException.badRequest("Provide either endsOn or a term");
        }
        if (start.isBefore(EARLIEST) || end.isAfter(LATEST) || !end.isAfter(start)) {
            throw ApiException.badRequest("Deposit dates must be ordered and within years 0001–9999");
        }
        return end;
    }
}
