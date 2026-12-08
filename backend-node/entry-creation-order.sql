ALTER TABLE entries ADD COLUMN created_at DATETIME(6) DEFAULT NULL;
ALTER TABLE entries MODIFY COLUMN created_at DATETIME(6) NULL DEFAULT CURRENT_TIMESTAMP(6);
CREATE INDEX entries_owner_creation_order_idx ON entries (user_id, occurred_on, created_at, id);
