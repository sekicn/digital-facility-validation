BEGIN IMMEDIATE;
CREATE TABLE work_releases (
 id TEXT PRIMARY KEY,
 work TEXT NOT NULL REFERENCES works(id),
 owner TEXT NOT NULL,
 revision INTEGER NOT NULL,
 document TEXT NOT NULL,
 digest TEXT NOT NULL,
 expires INTEGER NOT NULL,
 revoked INTEGER NOT NULL DEFAULT 0,
 created INTEGER NOT NULL
);
CREATE INDEX work_releases_owner ON work_releases(owner);
PRAGMA user_version=10;
COMMIT;
