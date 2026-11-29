ALTER TABLE cards ADD COLUMN expires_on date;
ALTER TABLE cards ADD COLUMN frozen boolean NOT NULL DEFAULT false;
ALTER TABLE cards ADD CONSTRAINT cards_expiry_range CHECK (expires_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31');

CREATE OR REPLACE VIEW card_balances AS
SELECT c.id, c.user_id, c.name, c.currency, c.initial_balance,
       c.initial_balance + coalesce(e.net, 0) + coalesce(a.net, 0) AS balance,
       c.expires_on, c.frozen
FROM cards c
LEFT JOIN LATERAL (
    SELECT sum(CASE kind WHEN 'INCOME' THEN amount ELSE -amount END) AS net
    FROM entries WHERE card_id = c.id
) e ON true
LEFT JOIN LATERAL (
    SELECT sum(amount) AS net FROM card_adjustments WHERE card_id = c.id
) a ON true;
