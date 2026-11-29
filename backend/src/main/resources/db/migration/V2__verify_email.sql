ALTER TABLE users ADD COLUMN full_name varchar(160);
ALTER TABLE users ADD COLUMN email_verified_at timestamptz;
UPDATE users SET email_verified_at = now();
ALTER TABLE users ADD CONSTRAINT pending_user_has_name
    CHECK (email_verified_at IS NOT NULL OR (full_name IS NOT NULL AND length(trim(full_name)) > 0));

CREATE TABLE email_verifications (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    token_hash text UNIQUE NOT NULL,
    sent_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX email_verifications_expiry_idx ON email_verifications (expires_at);
