CREATE TABLE cards (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    name varchar(100) NOT NULL,
    currency char(3) NOT NULL,
    initial_balance numeric(18,2) NOT NULL,
    UNIQUE (user_id, currency, id)
);

ALTER TABLE entries ADD COLUMN card_id uuid;
ALTER TABLE entries ADD CONSTRAINT entries_card_owner_currency_fk
    FOREIGN KEY (user_id, currency, card_id) REFERENCES cards (user_id, currency, id);
CREATE INDEX entries_card_idx ON entries (card_id) WHERE card_id IS NOT NULL;

CREATE TABLE card_adjustments (
    id uuid PRIMARY KEY,
    card_id uuid NOT NULL REFERENCES cards ON DELETE CASCADE,
    amount numeric(18,2) NOT NULL CHECK (amount <> 0),
    note varchar(500),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX card_adjustments_card_idx ON card_adjustments (card_id, created_at);

CREATE VIEW card_balances AS
SELECT c.id, c.user_id, c.name, c.currency, c.initial_balance,
       c.initial_balance + coalesce(e.net, 0) + coalesce(a.net, 0) AS balance
FROM cards c
LEFT JOIN LATERAL (
    SELECT sum(CASE kind WHEN 'INCOME' THEN amount ELSE -amount END) AS net
    FROM entries WHERE card_id = c.id
) e ON true
LEFT JOIN LATERAL (
    SELECT sum(amount) AS net FROM card_adjustments WHERE card_id = c.id
) a ON true;
