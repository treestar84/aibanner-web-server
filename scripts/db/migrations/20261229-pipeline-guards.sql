-- Additive, compatible with the existing snapshot schema and disabled content bundles.
CREATE TABLE IF NOT EXISTS resource_lease (
  key TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS resource_budget (
  bucket TEXT NOT NULL, day DATE NOT NULL, used BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, day)
);
CREATE TABLE IF NOT EXISTS snapshot_runs (
  mode TEXT NOT NULL,
  slot_utc TIMESTAMPTZ NOT NULL,
  scheduled_utc TIMESTAMPTZ,
  trigger_id TEXT UNIQUE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'published', 'failed')),
  snapshot_id TEXT,
  PRIMARY KEY (mode, slot_utc)
);
