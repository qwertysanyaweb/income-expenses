ALTER TABLE entries DROP CONSTRAINT entries_card_owner_currency_fk;
ALTER TABLE entries ADD CONSTRAINT entries_card_owner_currency_fk
    FOREIGN KEY (user_id, currency, card_id) REFERENCES cards (user_id, currency, id)
    ON DELETE SET NULL (card_id);

ALTER TABLE deposits ADD COLUMN opening_entry_id uuid UNIQUE REFERENCES entries;
ALTER TABLE deposit_topups ADD COLUMN expense_entry_id uuid UNIQUE REFERENCES entries;
