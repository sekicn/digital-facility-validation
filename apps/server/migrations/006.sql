BEGIN IMMEDIATE;
CREATE TABLE device_profiles (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL,
 document TEXT NOT NULL,
 detail_template_version TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE TABLE device_instances (
 id TEXT PRIMARY KEY,
 profile_id TEXT NOT NULL REFERENCES device_profiles(id),
 data_source_id TEXT REFERENCES sources(id),
 external_device_id TEXT NOT NULL,
 display_alias TEXT NOT NULL,
 binding TEXT NOT NULL
);
CREATE INDEX device_instances_source ON device_instances(data_source_id);
CREATE TABLE audit_logs (
 event TEXT NOT NULL,
 result TEXT NOT NULL,
 target_digest TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE INDEX audit_logs_created ON audit_logs(created_at);
ALTER TABLE releases ADD COLUMN cards TEXT;
PRAGMA user_version=6;
COMMIT;
