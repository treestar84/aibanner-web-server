-- One shared row tracks the current UTC day's community image writes.
CREATE TABLE IF NOT EXISTS community_upload_budget (
  singleton boolean PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  budget_day date NOT NULL,
  upload_count integer NOT NULL CHECK (upload_count >= 0),
  uploaded_bytes bigint NOT NULL CHECK (uploaded_bytes >= 0),
  device_counts jsonb NOT NULL CHECK (jsonb_typeof(device_counts) = 'object')
);
