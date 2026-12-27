BEGIN IMMEDIATE;
CREATE TABLE works (
 id TEXT PRIMARY KEY,
 owner TEXT NOT NULL,
 revision INTEGER NOT NULL,
 document TEXT NOT NULL,
 updated INTEGER NOT NULL
);
CREATE INDEX works_owner ON works(owner);
PRAGMA user_version=9;
COMMIT;
