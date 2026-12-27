BEGIN IMMEDIATE;
CREATE TABLE work_release_resources (
 release TEXT NOT NULL REFERENCES work_releases(id),
 kind TEXT NOT NULL CHECK(kind IN ('scene','device','asset','field')),
 parent TEXT NOT NULL DEFAULT '',
 internal_id TEXT NOT NULL,
 public_id TEXT NOT NULL,
 version TEXT,
 PRIMARY KEY(release,kind,parent,internal_id)
);
CREATE INDEX work_release_resources_public ON work_release_resources(release,kind,public_id);
PRAGMA user_version=11;
COMMIT;
