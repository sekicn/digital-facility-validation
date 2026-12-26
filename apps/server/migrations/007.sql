BEGIN IMMEDIATE;
ALTER TABLE sources ADD COLUMN protocol TEXT NOT NULL DEFAULT 'rest' CHECK(protocol IN ('rest','mqtt','sse','ws'));
PRAGMA user_version=7;
COMMIT;
