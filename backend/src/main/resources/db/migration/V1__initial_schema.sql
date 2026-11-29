CREATE TABLE users (
    id uuid PRIMARY KEY,
    email varchar(254) UNIQUE NOT NULL,
    password_hash text NOT NULL
);

CREATE TABLE refresh_tokens (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE INDEX refresh_tokens_expiry_idx ON refresh_tokens (expires_at);

CREATE TABLE categories (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('INCOME', 'EXPENSE')),
    name varchar(100) NOT NULL,
    image bytea,
    image_type text,
    UNIQUE (user_id, kind, id)
);
CREATE UNIQUE INDEX category_name_idx ON categories (user_id, kind, lower(name));

CREATE TABLE entries (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('INCOME', 'EXPENSE')),
    category_id uuid,
    amount numeric(18,2) NOT NULL CHECK (amount > 0),
    currency char(3) NOT NULL,
    occurred_on date NOT NULL,
    description varchar(500),
    FOREIGN KEY (user_id, kind, category_id) REFERENCES categories (user_id, kind, id)
        ON DELETE SET NULL (category_id)
);
CREATE INDEX entries_owner_date_idx ON entries (user_id, occurred_on, id);

CREATE TABLE deposits (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    name varchar(100) NOT NULL,
    kind text NOT NULL CHECK (kind IN ('FIXED', 'REPLENISHABLE')),
    principal numeric(18,2) NOT NULL CHECK (principal > 0),
    currency char(3) NOT NULL,
    annual_rate numeric(9,4) NOT NULL CHECK (annual_rate BETWEEN 0 AND 1000),
    starts_on date NOT NULL,
    ends_on date NOT NULL CHECK (ends_on > starts_on)
);
CREATE INDEX deposits_owner_date_idx ON deposits (user_id, starts_on, id);

CREATE TABLE deposit_topups (
    id uuid PRIMARY KEY,
    deposit_id uuid NOT NULL REFERENCES deposits ON DELETE CASCADE,
    amount numeric(18,2) NOT NULL CHECK (amount > 0),
    occurred_on date NOT NULL
);
CREATE INDEX topups_deposit_date_idx ON deposit_topups (deposit_id, occurred_on, id);
