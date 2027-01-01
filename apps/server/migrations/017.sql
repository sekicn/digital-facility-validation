BEGIN IMMEDIATE;
ALTER TABLE sources ADD COLUMN history_endpoint TEXT;
CREATE TABLE work_release_history (
 release TEXT PRIMARY KEY REFERENCES work_releases(id),
 allowed INTEGER NOT NULL CHECK(allowed=1)
);
CREATE TABLE work_release_history_sources (
 release TEXT NOT NULL REFERENCES work_releases(id),
 source TEXT NOT NULL,
 public_id TEXT NOT NULL,
 PRIMARY KEY(release,source)
);
PRAGMA user_version=17;
COMMIT;
