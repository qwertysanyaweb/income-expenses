CREATE TABLE users (
    id CHAR(36) PRIMARY KEY,
    email VARCHAR(254) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    full_name VARCHAR(160),
    email_verified_at DATETIME(6),
    CHECK (email_verified_at IS NOT NULL OR (full_name IS NOT NULL AND LENGTH(TRIM(full_name)) > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE refresh_tokens (
    token_hash VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    expires_at DATETIME(6) NOT NULL,
    INDEX (expires_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE email_verifications (
    user_id CHAR(36) PRIMARY KEY,
    token_hash VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    sent_at DATETIME(6) NOT NULL,
    expires_at DATETIME(6) NOT NULL,
    INDEX (expires_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE categories (
    id CHAR(36) PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    kind ENUM('INCOME', 'EXPENSE') NOT NULL,
    name VARCHAR(100) NOT NULL,
    normalized_name VARCHAR(100) COLLATE utf8mb4_bin GENERATED ALWAYS AS (LOWER(name)) STORED,
    image MEDIUMBLOB,
    image_type VARCHAR(100),
    UNIQUE (user_id, kind, normalized_name),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE cards (
    id CHAR(36) PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    name VARCHAR(100) NOT NULL,
    currency CHAR(3) NOT NULL,
    initial_balance DECIMAL(18,2) NOT NULL,
    expires_on DATE,
    frozen BOOLEAN NOT NULL DEFAULT FALSE,
    INDEX (user_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE transfers (
    id CHAR(36) PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    kind ENUM('INTERNAL', 'OUTGOING', 'INCOMING') NOT NULL,
    from_card_id CHAR(36),
    to_card_id CHAR(36),
    from_card_name VARCHAR(100),
    to_card_name VARCHAR(100),
    counterparty VARCHAR(100),
    amount DECIMAL(18,2) NOT NULL CHECK (amount > 0),
    fee_percent DECIMAL(7,4) NOT NULL CHECK (fee_percent BETWEEN 0 AND 100),
    fee DECIMAL(18,2) NOT NULL,
    currency CHAR(3) NOT NULL,
    occurred_on DATE NOT NULL,
    INDEX (user_id, occurred_on, id),
    CHECK (fee >= 0 AND fee <= amount),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (from_card_id) REFERENCES cards(id) ON DELETE SET NULL,
    FOREIGN KEY (to_card_id) REFERENCES cards(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE entries (
    id CHAR(36) PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    kind ENUM('INCOME', 'EXPENSE') NOT NULL,
    category_id CHAR(36),
    card_id CHAR(36),
    amount DECIMAL(18,2) NOT NULL CHECK (amount > 0),
    currency CHAR(3) NOT NULL,
    occurred_on DATE NOT NULL,
    description VARCHAR(500),
    transfer_id CHAR(36),
    exclude_from_totals BOOLEAN NOT NULL DEFAULT FALSE,
    INDEX (user_id, occurred_on, id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL,
    FOREIGN KEY (card_id) REFERENCES cards(id) ON DELETE SET NULL,
    FOREIGN KEY (transfer_id) REFERENCES transfers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE card_adjustments (
    id CHAR(36) PRIMARY KEY,
    card_id CHAR(36) NOT NULL,
    amount DECIMAL(18,2) NOT NULL CHECK (amount <> 0),
    note VARCHAR(500),
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    INDEX (card_id, created_at),
    FOREIGN KEY (card_id) REFERENCES cards(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE deposits (
    id CHAR(36) PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    name VARCHAR(100) NOT NULL,
    kind ENUM('FIXED', 'REPLENISHABLE') NOT NULL,
    principal DECIMAL(18,2) NOT NULL CHECK (principal > 0),
    currency CHAR(3) NOT NULL,
    annual_rate DECIMAL(9,4) NOT NULL CHECK (annual_rate BETWEEN 0 AND 1000),
    starts_on DATE NOT NULL,
    ends_on DATE,
    opening_entry_id CHAR(36) UNIQUE,
    CHECK ((ends_on IS NOT NULL AND ends_on > starts_on) OR (ends_on IS NULL AND kind = 'REPLENISHABLE')),
    INDEX (user_id, starts_on, id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (opening_entry_id) REFERENCES entries(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE deposit_topups (
    id CHAR(36) PRIMARY KEY,
    deposit_id CHAR(36) NOT NULL,
    amount DECIMAL(18,2) NOT NULL CHECK (amount > 0),
    occurred_on DATE NOT NULL,
    expense_entry_id CHAR(36) UNIQUE,
    INDEX (deposit_id, occurred_on, id),
    FOREIGN KEY (deposit_id) REFERENCES deposits(id) ON DELETE CASCADE,
    FOREIGN KEY (expense_entry_id) REFERENCES entries(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE deposit_movements (
    id CHAR(36) PRIMARY KEY,
    deposit_id CHAR(36) NOT NULL,
    kind ENUM('WITHDRAWAL', 'INTEREST') NOT NULL,
    amount DECIMAL(18,2) NOT NULL CHECK (amount > 0),
    occurred_on DATE NOT NULL,
    income_entry_id CHAR(36) NOT NULL UNIQUE,
    INDEX (deposit_id, occurred_on, id),
    FOREIGN KEY (deposit_id) REFERENCES deposits(id) ON DELETE CASCADE,
    FOREIGN KEY (income_entry_id) REFERENCES entries(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE VIEW card_balances AS
SELECT c.*, c.initial_balance + COALESCE((
    SELECT SUM(CASE e.kind WHEN 'INCOME' THEN e.amount ELSE -e.amount END)
    FROM entries e WHERE e.card_id = c.id
), 0) + COALESCE((
    SELECT SUM(a.amount) FROM card_adjustments a WHERE a.card_id = c.id
), 0) AS balance
FROM cards c;

CREATE VIEW deposit_principal_changes AS
SELECT deposit_id, occurred_on, amount FROM deposit_topups
UNION ALL
SELECT deposit_id, occurred_on, -amount FROM deposit_movements WHERE kind = 'WITHDRAWAL';
