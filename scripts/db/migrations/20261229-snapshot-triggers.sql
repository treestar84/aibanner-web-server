-- Preserve each incoming workflow ID even when several schedules reach the same processing slot.
CREATE TABLE IF NOT EXISTS snapshot_triggers (
  trigger_id TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  scheduled_utc TIMESTAMPTZ,
  arrived_at TIMESTAMPTZ NOT NULL,
  slot_utc TIMESTAMPTZ NOT NULL,
  current_snapshot_id TEXT
);
CREATE INDEX IF NOT EXISTS snapshot_triggers_slot ON snapshot_triggers (mode, slot_utc);
