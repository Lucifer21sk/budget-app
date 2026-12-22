CREATE TABLE user_settings (
    user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
    theme TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('light','dark','system')),
    date_format TEXT NOT NULL DEFAULT 'DD.MM.YYYY'
        CHECK (date_format IN ('DD.MM.YYYY','DD/MM/YYYY','YYYY-MM-DD','MM/DD/YYYY')),
    chart_period TEXT NOT NULL DEFAULT '6' CHECK (chart_period IN ('3','6','12','all'))
);
