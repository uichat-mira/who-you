-- OPS-062: fixed-window counters for IMAP/SMTP link attempts.
--
-- CREDENTIAL-SECURITY-CONTRACT §5.4 requires binding submissions to be rate
-- limited so the endpoint cannot be used as a password oracle: 10 per account
-- per hour, 3 per (account, target) per hour, and 10 per target globally.
--
-- One row per scope. `scope` is a coarse label (`account:<id>`,
-- `target:<accountId>:<host>`, `target-global:<host>`), and hosts appear here
-- only as user data like in `mailbox_remote_targets`: never logged or returned.
-- A fixed window keeps the arithmetic trivial and auditable; it deliberately
-- trades exactness for a single atomic statement.

CREATE TABLE imap_link_attempts (
	scope TEXT PRIMARY KEY,
	window_started_at INTEGER NOT NULL,
	attempts INTEGER NOT NULL CHECK (attempts >= 0)
);

-- Rows outside the current window are dead weight; the sweep keeps the table small.
CREATE INDEX imap_link_attempts_window ON imap_link_attempts (window_started_at);
