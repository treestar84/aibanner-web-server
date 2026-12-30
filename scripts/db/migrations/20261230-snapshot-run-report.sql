-- Nullable and additive. Previous deployments can keep writing their existing columns.
ALTER TABLE snapshot_runs ADD COLUMN IF NOT EXISTS run_report JSONB;
