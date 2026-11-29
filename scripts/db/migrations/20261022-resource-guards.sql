CREATE TABLE IF NOT EXISTS resource_budget (
  bucket TEXT NOT NULL, day DATE NOT NULL, used BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, day)
);
CREATE TABLE IF NOT EXISTS resource_lease (
  key TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS uploaded_images (
  url TEXT PRIMARY KEY, owner TEXT NOT NULL, bytes INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS uploaded_images_owner ON uploaded_images(owner);
