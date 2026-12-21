CREATE TABLE ibkr_connections (
    user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    token_cipher TEXT,
    query_id TEXT NOT NULL,
    history_query_id TEXT,
    tracking_start TEXT NOT NULL,
    auto_sync INTEGER NOT NULL DEFAULT 0 CHECK(auto_sync IN (0,1)),
    sync_hour INTEGER NOT NULL DEFAULT 12 CHECK(sync_hour BETWEEN 0 AND 23),
    sync_zone TEXT NOT NULL DEFAULT 'UTC',
    token_expires TEXT,
    next_sync INTEGER,
    last_success TEXT
);
CREATE INDEX ibkr_due_connections ON ibkr_connections(next_sync) WHERE auto_sync=1 AND token_cipher IS NOT NULL;

CREATE TABLE ibkr_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('test','connect','sync','history')),
    status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','waiting','success','failed','cancelled')),
    settings TEXT,
    token_cipher TEXT,
    reference_code TEXT,
    due INTEGER NOT NULL,
    last_request INTEGER NOT NULL DEFAULT 0,
    lease_id TEXT,
    lease_until INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TEXT,
    report_date TEXT,
    imported INTEGER NOT NULL DEFAULT 0,
    updated INTEGER NOT NULL DEFAULT 0,
    duplicates INTEGER NOT NULL DEFAULT 0,
    error TEXT
);
CREATE UNIQUE INDEX ibkr_active_user_job ON ibkr_jobs(user_id) WHERE status IN ('queued','waiting');
CREATE INDEX ibkr_jobs_due ON ibkr_jobs(due) WHERE status IN ('queued','waiting');
CREATE INDEX ibkr_jobs_user ON ibkr_jobs(user_id,id DESC);

CREATE TABLE ibkr_transactions (
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL,
    date TEXT NOT NULL,
    type TEXT NOT NULL,
    conid TEXT,
    eur_cents INTEGER,
    cancelled INTEGER NOT NULL DEFAULT 0,
    observed_to TEXT NOT NULL,
    detail TEXT NOT NULL,
    PRIMARY KEY (user_id,source_id)
);
CREATE INDEX ibkr_transactions_date ON ibkr_transactions(user_id,date DESC,source_id DESC);
CREATE INDEX ibkr_transactions_instrument ON ibkr_transactions(user_id,conid,date DESC);
CREATE INDEX ibkr_external_cash ON ibkr_transactions(user_id,date)
    WHERE type IN ('deposit','withdrawal') AND cancelled=0;

-- A report date is an immutable identity; corrections replace the observed values.
-- Holdings and cash in detail are date-scoped snapshots, not inferred positions.
CREATE TABLE ibkr_snapshots (
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    nav_cents INTEGER,
    detail TEXT NOT NULL,
    PRIMARY KEY(user_id,date)
);
CREATE TABLE ibkr_coverage (
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    from_date TEXT NOT NULL,
    to_date TEXT NOT NULL,
    warnings INTEGER NOT NULL,
    PRIMARY KEY(user_id,from_date,to_date)
);
CREATE TABLE ibkr_fx (
    currency TEXT NOT NULL,
    requested_date TEXT NOT NULL,
    rate_date TEXT NOT NULL,
    rate TEXT NOT NULL,
    PRIMARY KEY(currency,requested_date)
);
