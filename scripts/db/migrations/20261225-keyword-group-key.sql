-- 순위 밖에 묶어 보여줄 소식의 종류 (예: 'dev-release'). NULL이면 순위에 드는 소식.
ALTER TABLE keywords ADD COLUMN IF NOT EXISTS group_key TEXT;
