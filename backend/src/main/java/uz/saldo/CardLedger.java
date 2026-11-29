package uz.saldo;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

@Service
class CardLedger {
    private final JdbcClient db;

    CardLedger(JdbcClient db) {
        this.db = db;
    }

    // Hold this lock through commit for every write that can change a card balance.
    void lock(UUID owner) {
        db.sql("SELECT id FROM users WHERE id = :id FOR NO KEY UPDATE")
                .param("id", owner).query(UUID.class).optional().orElseThrow(ApiException::unauthorized);
    }

    UUID depositExpense(UUID owner, UUID card, BigDecimal amount, String currency, LocalDate date, String description) {
        requireActive(owner, card, currency);
        BigDecimal balance = db.sql("""
                SELECT balance FROM card_balances WHERE id = :card AND user_id = :owner AND currency = :currency
                """).param("card", card).param("owner", owner).param("currency", currency)
                .query(BigDecimal.class).optional()
                .orElseThrow(() -> ApiException.badRequest("Choose your card in the deposit currency"));
        if (amount.compareTo(balance) > 0) {
            throw ApiException.badRequest("Insufficient card balance");
        }
        UUID category = category(owner, EntryController.Kind.EXPENSE, "Вклад");
        UUID entry = UUID.randomUUID();
        db.sql("""
                INSERT INTO entries (id, user_id, kind, category_id, card_id, amount, currency, occurred_on, description)
                VALUES (:id, :owner, 'EXPENSE', :category, :card, :amount, :currency, :date, :description)
                """).param("id", entry).param("owner", owner).param("category", category).param("card", card)
                .param("amount", amount).param("currency", currency).param("date", date)
                .param("description", description).update();
        return entry;
    }

    UUID depositIncome(UUID owner, UUID card, BigDecimal amount, String currency, LocalDate date,
                       String description, boolean withdrawal) {
        requireActive(owner, card, currency);
        UUID category = category(owner, EntryController.Kind.INCOME, withdrawal ? "Вклад" : "Проценты по вкладу");
        UUID entry = UUID.randomUUID();
        db.sql("""
                INSERT INTO entries (id, user_id, kind, category_id, card_id, amount, currency, occurred_on,
                    description, exclude_from_totals)
                VALUES (:id, :owner, 'INCOME', :category, :card, :amount, :currency, :date, :description, :withdrawal)
                """).param("id", entry).param("owner", owner).param("category", category).param("card", card)
                .param("amount", amount).param("currency", currency).param("date", date)
                .param("description", description).param("withdrawal", withdrawal).update();
        return entry;
    }

    UUID category(UUID owner, EntryController.Kind kind, String name) {
        return db.sql("""
                INSERT INTO categories (id, user_id, kind, name) VALUES (:id, :owner, :kind, :name)
                ON CONFLICT (user_id, kind, lower(name)) DO UPDATE SET name = categories.name RETURNING id
                """).param("id", UUID.randomUUID()).param("owner", owner).param("kind", kind.name()).param("name", name)
                .query(UUID.class).single();
    }

    void requireActive(UUID owner, UUID card, String currency) {
        boolean frozen = db.sql("SELECT frozen FROM cards WHERE id = :card AND user_id = :owner AND currency = :currency")
                .param("card", card).param("owner", owner).param("currency", currency)
                .query(Boolean.class).optional()
                .orElseThrow(() -> ApiException.badRequest("Choose your card in the operation currency"));
        if (frozen) throw ApiException.badRequest("Card is frozen");
    }

    void requireUnlinkedEntry(UUID owner, UUID entry) {
        if (db.sql("SELECT EXISTS (SELECT 1 FROM entries WHERE id = :entry AND user_id = :owner AND transfer_id IS NOT NULL)")
                .param("owner", owner).param("entry", entry).query(Boolean.class).single()) {
            throw new ApiException(HttpStatus.CONFLICT, "Transfer entry is managed from transfers");
        }
        boolean linked = db.sql("""
                SELECT EXISTS (
                    SELECT 1 FROM deposits WHERE user_id = :owner AND opening_entry_id = :entry
                    UNION ALL
                    SELECT 1 FROM deposit_topups t JOIN deposits d ON d.id = t.deposit_id
                    WHERE d.user_id = :owner AND t.expense_entry_id = :entry
                    UNION ALL
                    SELECT 1 FROM deposit_movements m JOIN deposits d ON d.id = m.deposit_id
                    WHERE d.user_id = :owner AND m.income_entry_id = :entry
                )
                """).param("owner", owner).param("entry", entry).query(Boolean.class).single();
        if (linked) {
            throw new ApiException(HttpStatus.CONFLICT, "Deposit expense is managed from the deposit");
        }
    }
}
