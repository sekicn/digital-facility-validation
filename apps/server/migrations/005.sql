BEGIN IMMEDIATE;
ALTER TABLE assets ADD COLUMN asset_root_id TEXT NOT NULL DEFAULT '';
UPDATE assets SET asset_root_id=id WHERE asset_root_id='';
ALTER TABLE assets ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE drafts ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX assets_root_version ON assets(asset_root_id,version);
PRAGMA user_version=5;
COMMIT;
