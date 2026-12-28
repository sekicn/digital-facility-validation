BEGIN IMMEDIATE;
CREATE TABLE work_release_drafts (
 release TEXT PRIMARY KEY REFERENCES work_releases(id),
 document TEXT NOT NULL,
 aliases TEXT NOT NULL
);
CREATE INDEX work_releases_history ON work_releases(work,created);
PRAGMA user_version=13;
COMMIT;
