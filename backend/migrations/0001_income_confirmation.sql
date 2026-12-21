ALTER TABLE income_sources ADD COLUMN archived_at TEXT;
ALTER TABLE income_sources ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;

CREATE TABLE income_source_versions (
    source_id INTEGER NOT NULL REFERENCES income_sources(id) ON DELETE CASCADE,
    effective_date TEXT NOT NULL,
    name TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    currency TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('salary', 'bonus', 'gift', 'sales', 'other')),
    frequency TEXT NOT NULL CHECK (frequency IN ('weekly', 'biweekly', 'monthly', 'quarterly', 'yearly')),
    start_date TEXT NOT NULL,
    end_date TEXT,
    monthly_day INTEGER CHECK (monthly_day BETWEEN 0 AND 31),
    is_active INTEGER NOT NULL CHECK (is_active IN (0, 1)),
    notes TEXT,
    PRIMARY KEY (source_id, effective_date)
);

INSERT INTO income_source_versions
    (source_id, effective_date, name, amount_cents, currency, category, frequency,
     start_date, monthly_day, is_active)
SELECT id, '0001-01-01', name, amount_cents, currency, 'salary', frequency,
       COALESCE(date(next_payment_date, '+0 days'), date(created_at), date('now')),
       CASE WHEN frequency = 'monthly' THEN CAST(strftime('%d',
           COALESCE(date(next_payment_date, '+0 days'), date(created_at), date('now'))) AS INTEGER) END,
       is_active
FROM income_sources;

ALTER TABLE income_transactions ADD COLUMN category TEXT NOT NULL DEFAULT 'other'
    CHECK (category IN ('salary', 'bonus', 'gift', 'sales', 'other'));
ALTER TABLE income_transactions ADD COLUMN notes TEXT;
ALTER TABLE income_transactions ADD COLUMN scheduled_date TEXT;
ALTER TABLE income_transactions ADD COLUMN expected_amount_cents INTEGER CHECK (expected_amount_cents > 0);
ALTER TABLE income_transactions ADD COLUMN future_amount_from TEXT;

UPDATE income_transactions SET category = 'salary' WHERE income_source_id IS NOT NULL;

CREATE UNIQUE INDEX income_confirmed_occurrence
    ON income_transactions (income_source_id, scheduled_date)
    WHERE scheduled_date IS NOT NULL;
CREATE INDEX income_received_by_month ON income_transactions (user_id, income_date);

-- This fires only for a newly inserted confirmation. A failed or duplicate
-- insert cannot change a source. The date/amount snapshot stays on the receipt.
CREATE TRIGGER income_update_future_amount
AFTER INSERT ON income_transactions
WHEN NEW.future_amount_from IS NOT NULL
BEGIN
    INSERT INTO income_source_versions
        (source_id, effective_date, name, amount_cents, currency, category,
         frequency, start_date, end_date, monthly_day, is_active, notes)
    SELECT source_id, NEW.future_amount_from, name, NEW.amount_cents, currency, category,
           frequency, start_date, end_date, monthly_day, is_active, notes
    FROM income_source_versions
    WHERE source_id = NEW.income_source_id AND effective_date <= NEW.future_amount_from
    ORDER BY effective_date DESC LIMIT 1
    ON CONFLICT(source_id, effective_date) DO UPDATE SET amount_cents = excluded.amount_cents;

    UPDATE income_source_versions SET amount_cents = NEW.amount_cents
    WHERE source_id = NEW.income_source_id AND effective_date > NEW.future_amount_from;

    UPDATE income_sources SET revision = revision + 1 WHERE id = NEW.income_source_id;
END;
