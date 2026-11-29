CREATE TABLE transfers (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('INTERNAL', 'OUTGOING', 'INCOMING')),
    from_card_id uuid,
    to_card_id uuid,
    from_card_name varchar(100),
    to_card_name varchar(100),
    counterparty varchar(100),
    amount numeric(18,2) NOT NULL CHECK (amount > 0),
    fee_percent numeric(7,4) NOT NULL CHECK (fee_percent BETWEEN 0 AND 100),
    fee numeric(18,2) NOT NULL CHECK (fee >= 0 AND fee <= amount),
    currency char(3) NOT NULL,
    occurred_on date NOT NULL,
    FOREIGN KEY (user_id, currency, from_card_id) REFERENCES cards (user_id, currency, id) ON DELETE SET NULL (from_card_id),
    FOREIGN KEY (user_id, currency, to_card_id) REFERENCES cards (user_id, currency, id) ON DELETE SET NULL (to_card_id),
    UNIQUE (user_id, id)
);
CREATE INDEX transfers_owner_date_idx ON transfers (user_id, occurred_on, id);
CREATE INDEX transfers_from_card_idx ON transfers (from_card_id) WHERE from_card_id IS NOT NULL;
CREATE INDEX transfers_to_card_idx ON transfers (to_card_id) WHERE to_card_id IS NOT NULL;

ALTER TABLE entries ADD COLUMN transfer_id uuid;
ALTER TABLE entries ADD COLUMN exclude_from_totals boolean NOT NULL DEFAULT false;
ALTER TABLE entries ADD CONSTRAINT entries_transfer_fk FOREIGN KEY (user_id, transfer_id)
    REFERENCES transfers (user_id, id) ON DELETE CASCADE;
CREATE INDEX entries_transfer_idx ON entries (transfer_id) WHERE transfer_id IS NOT NULL;
