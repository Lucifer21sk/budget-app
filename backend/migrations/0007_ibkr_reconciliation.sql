ALTER TABLE ibkr_coverage ADD COLUMN evidence TEXT;

CREATE TABLE ibkr_transfer_reviews (
    user_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_version TEXT NOT NULL,
    broker_type TEXT,
    invalidated INTEGER NOT NULL DEFAULT 0 CHECK(invalidated IN (0,1)),
    classification TEXT NOT NULL CHECK(classification IN ('deposit','withdrawal','internal','transfer_unclassified')),
    reviewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id,source_id),
    FOREIGN KEY (user_id,source_id) REFERENCES ibkr_transactions(user_id,source_id) ON DELETE CASCADE
);

CREATE TRIGGER ibkr_invalidate_transfer_review AFTER UPDATE ON ibkr_transactions
BEGIN
    UPDATE ibkr_transfer_reviews SET invalidated=1
    WHERE user_id=NEW.user_id AND source_id=NEW.source_id AND invalidated=0 AND
        (NEW.cancelled<>0 OR NEW.type<>'transfer_unclassified' OR
         source_version<>json_array(NEW.date,NEW.type,json_extract(NEW.detail,'$.amount'),
             json_extract(NEW.detail,'$.currency'),json_extract(NEW.detail,'$.name'),NEW.conid) OR
         (broker_type IS NOT NULL AND broker_type IS NOT json_extract(NEW.detail,'$.broker_type')));
END;

CREATE VIEW ibkr_effective_transactions AS
WITH source AS (
    SELECT t.*, json_array(t.date,t.type,json_extract(t.detail,'$.amount'),
        json_extract(t.detail,'$.currency'),json_extract(t.detail,'$.name'),t.conid) AS source_version
    FROM ibkr_transactions t
)
SELECT s.*, r.classification AS manual_type, r.reviewed_at,
    CASE WHEN r.invalidated=0 AND s.cancelled=0 AND s.type='transfer_unclassified' AND r.source_version=s.source_version
        AND (r.broker_type IS NULL OR r.broker_type IS json_extract(s.detail,'$.broker_type'))
        THEN r.classification ELSE s.type END AS effective_type,
    CASE WHEN r.source_id IS NULL THEN 'unresolved'
        WHEN r.invalidated=1 OR s.cancelled<>0 OR s.type<>'transfer_unclassified' OR r.source_version<>s.source_version OR
            (r.broker_type IS NOT NULL AND r.broker_type IS NOT json_extract(s.detail,'$.broker_type')) THEN 'changed'
        ELSE 'reviewed' END AS review_status
FROM source s LEFT JOIN ibkr_transfer_reviews r ON r.user_id=s.user_id AND r.source_id=s.source_id;
