-- 기존 신고는 글 신고로 남긴다. 같은 기기에서 추가 범위를 신고해도 한 표만 인정한다.
ALTER TABLE post_reports
  ADD COLUMN IF NOT EXISTS targets TEXT[] NOT NULL DEFAULT ARRAY['post']::text[],
  ADD COLUMN IF NOT EXISTS pending_targets TEXT[] NOT NULL DEFAULT ARRAY['post']::text[];
