-- Append-only, namespaced supply tables. Apply after worker/schema.sql.
-- Seed EVERY prepared book's identityKeys(book), aliases included, into
-- pt_supply_identities_v1(identity_key,owner_id,disposition,job_id)
-- using (key,book.id,'ready',NULL), INSERT OR IGNORE. Never reset these tables.
CREATE TABLE IF NOT EXISTS pt_supply_lease_v1 (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 job_id TEXT NOT NULL, lease_until INTEGER NOT NULL, next_allowed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pt_supply_jobs_v1 (
 id TEXT PRIMARY KEY, state TEXT NOT NULL,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, lease_until INTEGER NOT NULL,
 ready_added INTEGER NOT NULL DEFAULT 0, held_count INTEGER NOT NULL DEFAULT 0,
 retry_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS pt_supply_jobs_created_v1 ON pt_supply_jobs_v1(created_at DESC);
CREATE TABLE IF NOT EXISTS pt_supply_identities_v1 (
 identity_key TEXT PRIMARY KEY, owner_id TEXT NOT NULL,
 disposition TEXT NOT NULL CHECK(disposition IN ('ready','held')), job_id TEXT
);
CREATE INDEX IF NOT EXISTS pt_supply_identities_job_v1 ON pt_supply_identities_v1(job_id,disposition);
CREATE TABLE IF NOT EXISTS pt_supply_holds_v1 (
 id TEXT PRIMARY KEY, job_id TEXT NOT NULL, title TEXT NOT NULL, author TEXT NOT NULL,
 aliases_json TEXT NOT NULL, reasons_json TEXT NOT NULL, source_urls_json TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
-- Explicit-filter discovery only: no personal history and no reset on migration.
CREATE TABLE IF NOT EXISTS pt_supply_filter_cursors_v1 (
 filter_key TEXT PRIMARY KEY, next_sequence INTEGER NOT NULL CHECK(next_sequence>=0)
);
CREATE TABLE IF NOT EXISTS pt_supply_job_discovery_v1 (
 job_id TEXT PRIMARY KEY, filter_key TEXT NOT NULL,
 discovery_sequence INTEGER NOT NULL CHECK(discovery_sequence>=0),
 UNIQUE(filter_key,discovery_sequence)
);
CREATE TABLE IF NOT EXISTS pt_supply_metadata_v1 (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL DEFAULT 0,
 updated_at INTEGER NOT NULL
);
