-- Baseline for fresh databases. Existing tables and rows are left intact.
-- The Better Auth definitions match the current application adapter.

CREATE TABLE IF NOT EXISTS "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" date not null, "updatedAt" date not null);

CREATE TABLE IF NOT EXISTS "account" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" date, "refreshTokenExpiresAt" date, "scope" text, "password" text, "createdAt" date not null, "updatedAt" date not null);

CREATE TABLE IF NOT EXISTS "session" ("id" text not null primary key, "expiresAt" date not null, "token" text not null unique, "createdAt" date not null, "updatedAt" date not null, "ipAddress" text, "userAgent" text, "userId" text not null references "user" ("id") on delete cascade);

CREATE TABLE IF NOT EXISTS "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" date not null, "createdAt" date not null, "updatedAt" date not null);

CREATE INDEX IF NOT EXISTS "account_userId_idx" on "account" ("userId");

CREATE INDEX IF NOT EXISTS "session_userId_idx" on "session" ("userId");

CREATE INDEX IF NOT EXISTS "verification_identifier_idx" on "verification" ("identifier");


-- ==========================================
-- BUDGET APP DATABASE
-- All monetary amounts are stored in cents.
-- Dates use ISO format: YYYY-MM-DD.
-- ==========================================

-- 1. INCOME SOURCES
-- Recurring income, such as monthly salary.

CREATE TABLE IF NOT EXISTS income_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    currency TEXT NOT NULL DEFAULT 'EUR',
    frequency TEXT NOT NULL CHECK (
        frequency IN ('weekly', 'monthly', 'quarterly', 'yearly')
    ),
    next_payment_date TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 2. INCOME TRANSACTIONS
-- Actual income received, including one-time income.

CREATE TABLE IF NOT EXISTS income_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    income_source_id INTEGER REFERENCES income_sources(id) ON DELETE SET NULL,
    description TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    currency TEXT NOT NULL DEFAULT 'EUR',
    income_date TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 3. FIXED EXPENSES
-- Rent, subscriptions, insurance, phone contracts, etc.

CREATE TABLE IF NOT EXISTS fixed_expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    currency TEXT NOT NULL DEFAULT 'EUR',
    frequency TEXT NOT NULL CHECK (
        frequency IN ('weekly', 'monthly', 'quarterly', 'yearly')
    ),
    next_due_date TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 4. EVERYDAY EXPENSES
-- Groceries, restaurants, shopping, entertainment, etc.

CREATE TABLE IF NOT EXISTS everyday_expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    category TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    currency TEXT NOT NULL DEFAULT 'EUR',
    expense_date TEXT NOT NULL,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 5. SAVINGS GOALS
-- Emergency fund, travel, car, and other goals.

CREATE TABLE IF NOT EXISTS savings_goals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    target_amount_cents INTEGER NOT NULL
        CHECK (target_amount_cents > 0),
    currency TEXT NOT NULL DEFAULT 'EUR',
    target_date TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 6. SAVINGS TRANSACTIONS
-- Deposits and withdrawals from savings goals.

CREATE TABLE IF NOT EXISTS savings_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    goal_id INTEGER NOT NULL REFERENCES savings_goals(id)
        ON DELETE CASCADE,
    transaction_type TEXT NOT NULL CHECK (
        transaction_type IN ('deposit', 'withdrawal')
    ),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    transaction_date TEXT NOT NULL,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 7. INVESTMENT ACCOUNTS
-- For example, Interactive Brokers or another broker.

CREATE TABLE IF NOT EXISTS investment_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    broker TEXT,
    currency TEXT NOT NULL DEFAULT 'EUR',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 8. INVESTMENTS
-- Stocks, ETFs and other securities.

CREATE TABLE IF NOT EXISTS investments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL REFERENCES investment_accounts(id)
        ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    name TEXT NOT NULL,
    asset_type TEXT NOT NULL DEFAULT 'stock' CHECK (
        asset_type IN ('stock', 'etf', 'bond', 'crypto', 'other')
    ),
    exchange TEXT,
    currency TEXT NOT NULL DEFAULT 'USD',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, account_id, symbol)
);

-- 9. INVESTMENT TRANSACTIONS
-- Buys, sells, dividends and fees.

CREATE TABLE IF NOT EXISTS investment_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    investment_id INTEGER NOT NULL REFERENCES investments(id)
        ON DELETE CASCADE,
    transaction_type TEXT NOT NULL CHECK (
        transaction_type IN ('buy', 'sell', 'dividend', 'fee')
    ),
    quantity REAL NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    price_per_unit_cents INTEGER NOT NULL DEFAULT 0
        CHECK (price_per_unit_cents >= 0),
    total_amount_cents INTEGER NOT NULL CHECK (total_amount_cents >= 0),
    currency TEXT NOT NULL DEFAULT 'USD',
    transaction_date TEXT NOT NULL,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ==========================================
-- INDEXES
-- Improve queries and dashboard performance.
-- ==========================================

CREATE INDEX IF NOT EXISTS idx_income_user
ON income_sources(user_id);

CREATE INDEX IF NOT EXISTS idx_income_transactions_user_date
ON income_transactions(user_id, income_date);

CREATE INDEX IF NOT EXISTS idx_fixed_expenses_user
ON fixed_expenses(user_id);

CREATE INDEX IF NOT EXISTS idx_everyday_expenses_user_date
ON everyday_expenses(user_id, expense_date);

CREATE INDEX IF NOT EXISTS idx_savings_goals_user
ON savings_goals(user_id);

CREATE INDEX IF NOT EXISTS idx_savings_transactions_goal
ON savings_transactions(user_id, goal_id);

CREATE INDEX IF NOT EXISTS idx_investment_accounts_user
ON investment_accounts(user_id);

CREATE INDEX IF NOT EXISTS idx_investments_user
ON investments(user_id);

CREATE INDEX IF NOT EXISTS idx_investment_transactions_investment
ON investment_transactions(user_id, investment_id);
