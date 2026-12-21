CREATE TABLE expense_category_defaults (
    name TEXT PRIMARY KEY, icon TEXT NOT NULL, color TEXT NOT NULL
);
INSERT INTO expense_category_defaults VALUES
    ('Housing','house','blue'), ('Utilities','zap','orange'), ('Insurance','shield','slate'),
    ('Subscriptions','repeat','purple'), ('Groceries','shopping-cart','green'),
    ('Restaurants & Takeaway','utensils','red'), ('Transportation','train-front','cyan'),
    ('Shopping','shopping-bag','pink'), ('Entertainment','gamepad-2','purple'),
    ('Health','heart-pulse','red'), ('Fitness','dumbbell','green'), ('Travel','plane','blue'),
    ('Other','wallet','slate');

CREATE TABLE expense_category_setup (
    user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE
);
CREATE TABLE expense_categories (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    icon TEXT NOT NULL,
    color TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1)),
    UNIQUE(user_id, name_key),
    UNIQUE(user_id, id)
);

WITH legacy AS (
    SELECT user_id, trim(category) AS label FROM fixed_expenses
    UNION
    SELECT user_id, trim(category) AS label FROM everyday_expenses
)
INSERT OR IGNORE INTO expense_categories(user_id,name,name_key,icon,color)
SELECT user_id, COALESCE(d.name,NULLIF(label,''),'Other'),
       lower(COALESCE(d.name,NULLIF(label,''),'Other')),
       COALESCE(d.icon,'wallet'), COALESCE(d.color,'slate')
FROM legacy LEFT JOIN expense_category_defaults d ON lower(d.name)=lower(legacy.label)
ORDER BY user_id, label;

ALTER TABLE everyday_expenses ADD COLUMN category_id INTEGER REFERENCES expense_categories(id);
UPDATE everyday_expenses SET category_id = (
    SELECT id FROM expense_categories c WHERE c.user_id=everyday_expenses.user_id
    AND c.name_key=lower(COALESCE(NULLIF(trim(everyday_expenses.category),''),'Other'))
);
CREATE INDEX everyday_expenses_category_id ON everyday_expenses(category_id);

ALTER TABLE fixed_expenses ADD COLUMN archived_at TEXT;
ALTER TABLE fixed_expenses ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
CREATE TABLE fixed_expense_versions (
    source_id INTEGER NOT NULL REFERENCES fixed_expenses(id) ON DELETE CASCADE,
    effective_date TEXT NOT NULL,
    name TEXT NOT NULL,
    category_id INTEGER NOT NULL REFERENCES expense_categories(id),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    frequency TEXT NOT NULL CHECK (frequency IN ('weekly','biweekly','monthly','quarterly','yearly')),
    start_date TEXT NOT NULL,
    end_date TEXT,
    monthly_day INTEGER CHECK (monthly_day BETWEEN 0 AND 31),
    is_active INTEGER NOT NULL CHECK (is_active IN (0,1)),
    notes TEXT,
    PRIMARY KEY (source_id,effective_date)
);
CREATE INDEX fixed_expense_versions_category_id ON fixed_expense_versions(category_id);
INSERT INTO fixed_expense_versions
    (source_id,effective_date,name,category_id,amount_cents,frequency,start_date,monthly_day,is_active)
SELECT f.id,'0001-01-01',f.name,c.id,f.amount_cents,f.frequency,
       COALESCE(date(f.next_due_date,'+0 days'),date(f.created_at),date('now')),
       CASE WHEN f.frequency='monthly' THEN CAST(strftime('%d',
           COALESCE(date(f.next_due_date,'+0 days'),date(f.created_at),date('now'))) AS INTEGER) END,
       CASE WHEN f.is_active=1 THEN 1 ELSE 0 END
FROM fixed_expenses f JOIN expense_categories c ON c.user_id=f.user_id
     AND c.name_key=lower(COALESCE(NULLIF(trim(f.category),''),'Other'));

CREATE TABLE fixed_expense_payments (
    id INTEGER PRIMARY KEY,
    source_id INTEGER NOT NULL REFERENCES fixed_expenses(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    scheduled_date TEXT NOT NULL,
    name TEXT NOT NULL,
    category_id INTEGER NOT NULL REFERENCES expense_categories(id),
    expected_amount_cents INTEGER NOT NULL CHECK (expected_amount_cents > 0),
    actual_amount_cents INTEGER CHECK (actual_amount_cents > 0),
    payment_date TEXT,
    notes TEXT,
    future_amount_from TEXT,
    CHECK ((actual_amount_cents IS NULL) = (payment_date IS NULL)),
    UNIQUE(source_id, scheduled_date)
);
CREATE INDEX fixed_expense_payments_scheduled ON fixed_expense_payments(user_id, scheduled_date);
CREATE INDEX fixed_expense_payments_actual ON fixed_expense_payments(user_id, payment_date);
CREATE INDEX fixed_expense_payments_category_id ON fixed_expense_payments(category_id);

-- The confirmation update and future revision execute in the same transaction.
CREATE TRIGGER fixed_expense_future_amount
AFTER UPDATE OF actual_amount_cents ON fixed_expense_payments
WHEN OLD.actual_amount_cents IS NULL AND NEW.actual_amount_cents IS NOT NULL AND NEW.future_amount_from IS NOT NULL
BEGIN
    INSERT INTO fixed_expense_versions
        (source_id,effective_date,name,category_id,amount_cents,frequency,start_date,end_date,monthly_day,is_active,notes)
    SELECT source_id,NEW.future_amount_from,name,category_id,NEW.actual_amount_cents,
           frequency,start_date,end_date,monthly_day,is_active,notes
    FROM fixed_expense_versions
    WHERE source_id=NEW.source_id AND effective_date<=NEW.future_amount_from
    ORDER BY effective_date DESC LIMIT 1
    ON CONFLICT(source_id,effective_date) DO UPDATE SET amount_cents=excluded.amount_cents;
    UPDATE fixed_expense_versions SET amount_cents=NEW.actual_amount_cents
    WHERE source_id=NEW.source_id AND effective_date>NEW.future_amount_from;
    UPDATE fixed_expenses SET revision=revision+1 WHERE id=NEW.source_id;
END;
