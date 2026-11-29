ALTER TABLE deposits ALTER COLUMN ends_on DROP NOT NULL;
ALTER TABLE deposits ADD CONSTRAINT indefinite_deposits_are_replenishable
    CHECK (ends_on IS NOT NULL OR kind = 'REPLENISHABLE');

CREATE TABLE deposit_movements (
    id uuid PRIMARY KEY,
    deposit_id uuid NOT NULL REFERENCES deposits ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('WITHDRAWAL', 'INTEREST')),
    amount numeric(18,2) NOT NULL CHECK (amount > 0),
    occurred_on date NOT NULL,
    income_entry_id uuid NOT NULL UNIQUE REFERENCES entries DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX deposit_movements_date_idx ON deposit_movements (deposit_id, occurred_on, id);

CREATE VIEW deposit_principal_changes AS
SELECT deposit_id, occurred_on, amount FROM deposit_topups
UNION ALL
SELECT deposit_id, occurred_on, -amount AS amount FROM deposit_movements WHERE kind = 'WITHDRAWAL';
