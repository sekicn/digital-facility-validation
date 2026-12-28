BEGIN IMMEDIATE;
CREATE TABLE managed_terminals (
 id TEXT PRIMARY KEY,
 release TEXT NOT NULL REFERENCES work_releases(id),
 owner TEXT NOT NULL,
 label TEXT NOT NULL,
 pair_digest TEXT UNIQUE,
 pair_expires INTEGER,
 credential_digest TEXT UNIQUE,
 authorized_until INTEGER NOT NULL,
 revoked INTEGER NOT NULL DEFAULT 0,
 created INTEGER NOT NULL
);
CREATE INDEX managed_terminals_owner ON managed_terminals(owner,created);
PRAGMA user_version=14;
COMMIT;
