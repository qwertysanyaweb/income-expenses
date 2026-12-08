ALTER TABLE entries ADD COLUMN created_at timestamptz;
ALTER TABLE entries ALTER COLUMN created_at SET DEFAULT clock_timestamp();
CREATE INDEX entries_owner_creation_order_idx ON entries (user_id, occurred_on, created_at NULLS FIRST, id);
