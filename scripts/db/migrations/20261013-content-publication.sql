-- 기존 서버도 계속 INSERT할 수 있도록 completed 기본값 유지.
-- 새 서버의 pipeline은 명시적으로 building을 쓰고 완료 후 completed로 바꾼다.
ALTER TABLE snapshots ADD COLUMN IF NOT EXISTS publication_status TEXT NOT NULL DEFAULT 'completed';
CREATE TABLE IF NOT EXISTS content_publish_leases (
  name TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL
);
