BEGIN IMMEDIATE;
CREATE TABLE work_release_inspection_export (
 release TEXT PRIMARY KEY REFERENCES work_releases(id),
 allowed INTEGER NOT NULL CHECK(allowed=1)
);
PRAGMA user_version=15;
COMMIT;
