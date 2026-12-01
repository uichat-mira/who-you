-- Short-lived, browser-transaction-bound result coordination across Workers.
-- The key is a digest of the validated state and verifier; a second digest binds the code; the successful
-- result is the existing AES-GCM sealed web session, never a plaintext token.
CREATE TABLE web_oauth_callbacks (
    transaction_key TEXT PRIMARY KEY,
    receipt TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    status INTEGER,
    result TEXT,
    CHECK ((status IS NULL AND result IS NULL) OR (status IS NOT NULL AND result IS NOT NULL))
);
CREATE INDEX web_oauth_callbacks_expiry ON web_oauth_callbacks(expires_at);
