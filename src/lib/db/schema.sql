-- AI Trend Widget — DB Schema v1
-- Vercel Postgres (PostgreSQL)

-- ============================================================
-- snapshots: 배치 실행 단위. append-only
-- ============================================================
CREATE TABLE IF NOT EXISTS snapshots (
  snapshot_id        TEXT        PRIMARY KEY,               -- e.g. "20260222_0900_KST"
  pipeline_mode      TEXT        NOT NULL DEFAULT 'realtime',
  updated_at_utc     TIMESTAMPTZ NOT NULL,
  next_update_at_utc TIMESTAMPTZ NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================
-- keywords: 스냅샷 scoped 키워드 랭킹
-- ============================================================
CREATE TABLE IF NOT EXISTS keywords (
  snapshot_id         TEXT        NOT NULL REFERENCES snapshots(snapshot_id),
  keyword_id          TEXT        NOT NULL,  -- 서버 발급 고정 ID (canonical)
  keyword             TEXT        NOT NULL,  -- 표시용 문자열
  keyword_ko          TEXT        NOT NULL DEFAULT '', -- 한국어 표시용 키워드
  keyword_en          TEXT        NOT NULL DEFAULT '', -- 영어 표시용 키워드
  rank                INTEGER     NOT NULL,
  delta_rank          INTEGER     NOT NULL DEFAULT 0,
  is_new              BOOLEAN     NOT NULL DEFAULT FALSE,
  score               FLOAT       NOT NULL DEFAULT 0,
  score_recency       FLOAT       NOT NULL DEFAULT 0,
  score_frequency     FLOAT       NOT NULL DEFAULT 0,
  score_authority     FLOAT       NOT NULL DEFAULT 0,
  score_velocity      FLOAT       NOT NULL DEFAULT 0,
  score_internal      FLOAT       NOT NULL DEFAULT 0,
  summary_short       TEXT        NOT NULL DEFAULT '',     -- <=440자(기본), 이모지/불릿 금지 (한국어)
  summary_short_en    TEXT        NOT NULL DEFAULT '',     -- <=440자(기본), 이모지/불릿 금지 (영어)
  primary_type        TEXT        NOT NULL DEFAULT 'news', -- news|social|data (legacy: web|video|image)
  top_source_title    TEXT,
  top_source_title_ko TEXT,
  top_source_title_en TEXT,
  top_source_url      TEXT,
  top_source_domain   TEXT,
  top_source_image_url TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (snapshot_id, keyword_id)
);

CREATE INDEX IF NOT EXISTS idx_keywords_snapshot_rank
  ON keywords(snapshot_id, rank);

-- 네이버 데이터랩 검색어트렌드 관심도 지수 보관 테이블.
-- 두 가지 역할을 겸한다:
--   1) 캐시 — 크론이 하루 4회 독립 프로세스로 돌기 때문에 인메모리 캐시로는
--      같은 날 같은 키워드를 4번 조회하는 낭비를 막을 수 없다. fetched_at으로
--      "오늘 이미 조회했는지"를 판단해 외부 호출을 건너뛴다.
--   2) 이력 — 응답 1회에 30일 구간 전체가 딸려오고 구간 길이는 쿼터 소진량과
--      무관하므로, 받은 날짜를 전부 저장해 추가 비용 없이 시계열을 쌓는다.
-- ratio는 절대 검색 횟수가 아니라 구간 내 최고점 기준 0~100 상대 지수이므로,
-- 재가공(0~1 스케일 등)은 저장이 아니라 조회 시점에 한다.
CREATE TABLE IF NOT EXISTS keyword_search_interest (
  keyword_text   TEXT NOT NULL,
  interest_date  DATE NOT NULL,
  ratio          NUMERIC(6,3) NOT NULL,
  fetched_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (keyword_text, interest_date)
);

CREATE INDEX IF NOT EXISTS idx_keyword_search_interest_fetched_at
  ON keyword_search_interest (keyword_text, fetched_at DESC);

-- ============================================================
-- keyword_aliases: 정규화 결과 (aliases → canonical)
-- ============================================================
CREATE TABLE IF NOT EXISTS keyword_aliases (
  canonical_keyword_id TEXT        NOT NULL,
  alias                TEXT        NOT NULL,
  lang                 TEXT        NOT NULL DEFAULT 'ko',
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (canonical_keyword_id, alias)
);

CREATE INDEX IF NOT EXISTS idx_aliases_alias
  ON keyword_aliases(alias);

-- ============================================================
-- sources: 스냅샷+키워드 scoped 출처 카드
-- ============================================================
CREATE TABLE IF NOT EXISTS sources (
  id               SERIAL,
  snapshot_id      TEXT        NOT NULL,
  keyword_id       TEXT        NOT NULL,
  type             TEXT        NOT NULL,   -- news|social|data (legacy: web|video|image)
  title            TEXT        NOT NULL,
  url              TEXT        NOT NULL,
  domain           TEXT        NOT NULL,
  published_at_utc TIMESTAMPTZ,
  snippet          TEXT,
  image_url        TEXT        NOT NULL,   -- 항상 존재 (default fallback)
  title_ko         TEXT,                   -- 한국어 번역 제목
  title_en         TEXT,                   -- 영어 번역 제목
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS idx_sources_snapshot_keyword_type
  ON sources(snapshot_id, keyword_id, type);

CREATE INDEX IF NOT EXISTS idx_sources_snapshot_keyword
  ON sources(snapshot_id, keyword_id);

-- 중복 정리: 동일 소스를 여러 번 insert한 과거 데이터 정리
WITH dedup AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY snapshot_id, keyword_id, type, url
      ORDER BY id ASC
    ) AS rn
  FROM sources
)
DELETE FROM sources
WHERE id IN (SELECT id FROM dedup WHERE rn > 1);

-- 재시도/중복 실행 시 동일 source 레코드 중복 삽입 방지
CREATE UNIQUE INDEX IF NOT EXISTS idx_sources_unique_row
  ON sources(snapshot_id, keyword_id, type, url);

-- ============================================================
-- keyword_daily_stats: 장기 보관(집계) 테이블
-- ============================================================
CREATE TABLE IF NOT EXISTS keyword_daily_stats (
  stat_date         DATE             NOT NULL,
  keyword_id        TEXT             NOT NULL,
  keyword_ko        TEXT             NOT NULL,
  keyword_en        TEXT             NOT NULL,
  primary_type      TEXT             NOT NULL,
  snapshot_count    INTEGER          NOT NULL DEFAULT 0,
  appearance_count  INTEGER          NOT NULL DEFAULT 0,
  best_rank         INTEGER          NOT NULL DEFAULT 9999,
  avg_rank          DOUBLE PRECISION NOT NULL DEFAULT 0,
  avg_score         DOUBLE PRECISION NOT NULL DEFAULT 0,
  last_seen_at_utc  TIMESTAMPTZ      NOT NULL,
  created_at        TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
  PRIMARY KEY (stat_date, keyword_id)
);

CREATE INDEX IF NOT EXISTS idx_keyword_daily_stats_keyword_date
  ON keyword_daily_stats(keyword_id, stat_date DESC);

-- ============================================================
-- Backfill / additive columns for existing databases
-- ============================================================
ALTER TABLE snapshots ADD COLUMN IF NOT EXISTS pipeline_mode TEXT NOT NULL DEFAULT 'realtime';
ALTER TABLE keywords ADD COLUMN IF NOT EXISTS keyword_ko TEXT NOT NULL DEFAULT '';
ALTER TABLE keywords ADD COLUMN IF NOT EXISTS keyword_en TEXT NOT NULL DEFAULT '';
ALTER TABLE keywords ADD COLUMN IF NOT EXISTS summary_short_en TEXT NOT NULL DEFAULT '';
ALTER TABLE keywords ADD COLUMN IF NOT EXISTS bullets_ko TEXT NOT NULL DEFAULT '[]';
ALTER TABLE keywords ADD COLUMN IF NOT EXISTS bullets_en TEXT NOT NULL DEFAULT '[]';
ALTER TABLE keywords ADD COLUMN IF NOT EXISTS top_source_title_ko TEXT;
ALTER TABLE keywords ADD COLUMN IF NOT EXISTS top_source_title_en TEXT;
ALTER TABLE keywords ADD COLUMN IF NOT EXISTS score_velocity FLOAT NOT NULL DEFAULT 0;
-- 순위 밖에 묶어 보여줄 소식의 종류 (예: 'dev-release'). NULL이면 순위에 드는 소식.
ALTER TABLE keywords ADD COLUMN IF NOT EXISTS group_key TEXT;
ALTER TABLE keywords ADD COLUMN IF NOT EXISTS score_engagement FLOAT NOT NULL DEFAULT 0;

ALTER TABLE sources ADD COLUMN IF NOT EXISTS title_ko TEXT;
ALTER TABLE sources ADD COLUMN IF NOT EXISTS title_en TEXT;
-- 출처 provider (naver 등 외부 검색 API 유래 소스는 보관 기간을 짧게 별도 관리)
ALTER TABLE sources ADD COLUMN IF NOT EXISTS provider TEXT;

UPDATE keywords
SET keyword_ko = keyword
WHERE COALESCE(keyword_ko, '') = '';

UPDATE keywords
SET keyword_en = keyword
WHERE COALESCE(keyword_en, '') = '';

-- ============================================================
-- search_daily_metrics: 검색 원문을 포함하지 않는 일별 요청 수 집계
-- ============================================================
CREATE TABLE IF NOT EXISTS search_daily_metrics (
  metric_date   DATE        PRIMARY KEY,
  request_count BIGINT      NOT NULL DEFAULT 0,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 이전 버전이 저장한 원문 검색어를 제거한다. 이 작업은 의도적으로 되돌릴 수 없다.
DROP TABLE IF EXISTS search_counts;

-- ============================================================
-- keyword_view_counts: 키워드별 사용자 조회 누적
-- 3일 생존 주기 기반 정리 대상 (retention 파이프라인에서 prune)
-- ============================================================
CREATE TABLE IF NOT EXISTS keyword_view_counts (
  keyword_id       TEXT        PRIMARY KEY,
  view_count       BIGINT      NOT NULL DEFAULT 0,
  last_viewed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_keyword_view_counts_view_count
  ON keyword_view_counts(view_count DESC);

CREATE INDEX IF NOT EXISTS idx_keyword_view_counts_last_viewed_at
  ON keyword_view_counts(last_viewed_at DESC);

-- 익명화된 조회 중복 방지 토큰. IP나 원문 User-Agent는 저장하지 않는다.
CREATE TABLE IF NOT EXISTS keyword_view_events (
  keyword_id   TEXT        NOT NULL,
  viewer_hash  TEXT        NOT NULL,
  bucket_start TIMESTAMPTZ NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (keyword_id, viewer_hash, bucket_start)
);

CREATE INDEX IF NOT EXISTS idx_keyword_view_events_created_at
  ON keyword_view_events(created_at);

-- ============================================================
-- manual_keywords: 관리자 수동 키워드 강제 노출
-- ============================================================
CREATE TABLE IF NOT EXISTS manual_keywords (
  id           SERIAL      PRIMARY KEY,
  keyword      TEXT        NOT NULL,
  mode         TEXT        NOT NULL DEFAULT 'realtime',
  ttl_hours    INTEGER     NOT NULL DEFAULT 6,
  enabled      BOOLEAN     NOT NULL DEFAULT TRUE,
  starts_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at   TIMESTAMPTZ NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_manual_keywords_active
  ON manual_keywords(mode, enabled, expires_at DESC);

WITH ranked_manual_keywords AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY mode, lower(keyword)
      ORDER BY
        CASE
          WHEN enabled = TRUE
            AND starts_at <= NOW()
            AND expires_at > NOW() THEN 0
          WHEN enabled = TRUE THEN 1
          ELSE 2
        END,
        expires_at DESC,
        updated_at DESC,
        id DESC
    ) AS row_num
  FROM manual_keywords
)
DELETE FROM manual_keywords mk
USING ranked_manual_keywords ranked
WHERE mk.id = ranked.id
  AND ranked.row_num > 1;

DROP INDEX IF EXISTS idx_manual_keywords_mode_keyword_lower;

CREATE UNIQUE INDEX IF NOT EXISTS uq_manual_keywords_mode_keyword_lower
  ON manual_keywords(mode, lower(keyword));

-- ============================================================
-- manual_youtube_links: 관리자 수동 유튜브 링크 큐레이션
-- ============================================================
CREATE TABLE IF NOT EXISTS manual_youtube_links (
  id            SERIAL      PRIMARY KEY,
  video_id      TEXT        NOT NULL,
  title         TEXT        NOT NULL,
  channel_name  TEXT        NOT NULL DEFAULT '',
  video_url     TEXT        NOT NULL,
  thumbnail_url TEXT        NOT NULL,
  published_at  TIMESTAMPTZ NOT NULL,
  video_type    TEXT        NOT NULL DEFAULT 'unknown',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE manual_youtube_links
  ADD COLUMN IF NOT EXISTS video_type TEXT NOT NULL DEFAULT 'unknown';

UPDATE manual_youtube_links
SET video_type = 'unknown'
WHERE video_type NOT IN ('longform', 'shorts', 'unknown');

ALTER TABLE manual_youtube_links
  DROP CONSTRAINT IF EXISTS chk_manual_youtube_links_video_type;

ALTER TABLE manual_youtube_links
  ADD CONSTRAINT chk_manual_youtube_links_video_type
  CHECK (video_type IN ('longform', 'shorts', 'unknown'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_manual_youtube_links_video_id
  ON manual_youtube_links(video_id);

CREATE INDEX IF NOT EXISTS idx_manual_youtube_links_updated_at
  ON manual_youtube_links(updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS youtube_videos (
  id               SERIAL      PRIMARY KEY,
  video_id         TEXT        NOT NULL UNIQUE,
  channel_id       TEXT        NOT NULL,
  channel_name     TEXT        NOT NULL,
  title            TEXT        NOT NULL,
  thumbnail_url    TEXT        NOT NULL,
  video_url        TEXT        NOT NULL,
  published_at     TIMESTAMPTZ NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  view_count       INTEGER,
  like_count       INTEGER,
  duration_seconds INTEGER,
  video_type       TEXT        NOT NULL DEFAULT 'unknown'
);

ALTER TABLE youtube_videos
  ADD COLUMN IF NOT EXISTS duration_seconds INTEGER;

ALTER TABLE youtube_videos
  ADD COLUMN IF NOT EXISTS video_type TEXT NOT NULL DEFAULT 'unknown';

UPDATE youtube_videos
SET video_type = 'unknown'
WHERE video_type NOT IN ('longform', 'shorts', 'unknown');

UPDATE youtube_videos
SET duration_seconds = NULL
WHERE duration_seconds < 0;

ALTER TABLE youtube_videos
  DROP CONSTRAINT IF EXISTS chk_youtube_videos_video_type;

ALTER TABLE youtube_videos
  ADD CONSTRAINT chk_youtube_videos_video_type
  CHECK (video_type IN ('longform', 'shorts', 'unknown'));

ALTER TABLE youtube_videos
  DROP CONSTRAINT IF EXISTS chk_youtube_videos_duration_seconds;

ALTER TABLE youtube_videos
  ADD CONSTRAINT chk_youtube_videos_duration_seconds
  CHECK (duration_seconds IS NULL OR duration_seconds >= 0);

CREATE INDEX IF NOT EXISTS idx_youtube_videos_published
  ON youtube_videos(published_at DESC);

CREATE INDEX IF NOT EXISTS idx_youtube_videos_channel
  ON youtube_videos(channel_id, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_youtube_videos_type_published
  ON youtube_videos(video_type, published_at DESC);

-- ============================================================
-- youtube_recommend_channels: 유튜브 추천 수집 채널 목록
-- ============================================================
CREATE TABLE IF NOT EXISTS youtube_recommend_channels (
  id             SERIAL      PRIMARY KEY,
  channel_id     TEXT        NOT NULL,
  channel_name   TEXT        NOT NULL,
  channel_handle TEXT        NOT NULL DEFAULT '',
  channel_url    TEXT        NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_youtube_recommend_channels_channel_id
  ON youtube_recommend_channels(channel_id);

CREATE INDEX IF NOT EXISTS idx_youtube_recommend_channels_updated_at
  ON youtube_recommend_channels(updated_at DESC, id DESC);

INSERT INTO youtube_recommend_channels (channel_id, channel_name, channel_handle, channel_url)
VALUES
  ('UCQNE2JmbasNYbjGAcuBiRRg', '조코딩 JoCoding', '@JoCoding', 'https://www.youtube.com/@JoCoding'),
  ('UCxj3eVTAv9KLdrowXcuCFDQ', '빌더 조쉬 Builder Josh', '@builderJosh', 'https://www.youtube.com/@builderJosh'),
  ('UCxZ2AlaT0hOmxzZVbF_j_Sw', '코드팩토리', '@codefactory', 'https://www.youtube.com/@codefactory'),
  ('UC6xro-nRXlpa4A5UoeFKUDA', '커서맛피아', '@cursormafia', 'https://www.youtube.com/@cursormafia'),
  ('UCztt42h03X49HFRGW9--Bhg', 'AI 보좌관', '@aiadjunct', 'https://www.youtube.com/@aiadjunct'),
  ('UCLR3sD0KB_dWpvcsrLP0aUg', '오늘코드', '@todaycode', 'https://www.youtube.com/@todaycode'),
  ('UCGU_CgteEqNSjiXcF0QfaKg', '데이터팝콘', '@data.popcorn', 'https://www.youtube.com/@data.popcorn'),
  ('UCifUR1eEHhhXxK_Q_XoArPQ', '큐제이씨', '@qjc_qjc', 'https://www.youtube.com/@qjc_qjc'),
  ('UC86HxrAQ4GS1Iq8LIvUYigQ', '소스놀이터', '@sourcePlayground', 'https://www.youtube.com/@sourcePlayground'),
  ('UCZ4mb62ECiTMw8DcbBcMLmA', '엔드플랜', '@ENDPLAN', 'https://www.youtube.com/@ENDPLAN'),
  ('UCA6KbBMswPWk6sMTVxDa5xg', '텐빌더', '@ten-builder', 'https://www.youtube.com/@ten-builder'),
  ('UC6VbqOLKkdDhdtnhuTYPKxA', 'SV 개발자', '@sv.developer', 'https://www.youtube.com/@sv.developer'),
  ('UCZ30aWiMw5C8mGcESlAGQbA', '짐코딩', '@gymcoding', 'https://www.youtube.com/@gymcoding'),
  ('UCeN2YeJcBCRJoXgzF_OU3qw', '언리얼테크', '@unrealtech', 'https://www.youtube.com/@unrealtech'),
  ('UCFmYIak2sRBXt2M3ep6U3QA', '제이초이', '@jayychoii', 'https://www.youtube.com/@jayychoii'),
  ('UC0WxGJnTB_04ViIrxPvFRmg', '메이커에반', '@maker-evan', 'https://www.youtube.com/@maker-evan'),
  ('UC1_ZZYZsHh2_DzCXN4VGVcQ', '개발동생', '@개발동생', 'https://www.youtube.com/@개발동생'),
  ('UCqeurGTkc3KXeEcBO4S_Jyw', '코난쌤 conanssam', '@conanssam', 'https://www.youtube.com/@conanssam'),
  ('UCSHbj8-YcdasMzqRzn_mHGA', '아이티커넥트', '@itconnect_dev', 'https://www.youtube.com/@itconnect_dev'),
  ('UCScI4bsr-RaGdYSC2QAHWug', '하울 바이브 코딩', '@howl_vibe', 'https://www.youtube.com/@howl_vibe'),
  ('UCDLlMjELbrJdETmSiAB68AA', '시민개발자 구씨', '@citizendev9c', 'https://www.youtube.com/@citizendev9c'),
  ('UCSOYuo3uOG3GCUFIeB4or7A', 'AISchool', '@aischool_ai', 'https://www.youtube.com/@aischool_ai'),
  ('UCqJNohiUt7qgGpKQh0O5yrQ', '잇다방 ITdabang', '@itdabang', 'https://www.youtube.com/@itdabang'),
  ('UCouEEn-xhyTN9K6wSXjBbVQ', 'AI싱크클럽', '@AISyncClub', 'https://www.youtube.com/@AISyncClub'),
  ('UCfZCgp-n4yLLEaX6E30Xh4w', '대모산 개발단', '@대모산개발단', 'https://www.youtube.com/@대모산개발단'),
  ('UCXKXULkq--aSgzScYeLYJog', '단테랩스', '@dante-labs', 'https://www.youtube.com/@dante-labs')
ON CONFLICT (channel_id) DO NOTHING;

-- ============================================================
-- source_ingestion_state: 소스별 증분 수집 상태 저장
-- ============================================================
CREATE TABLE IF NOT EXISTS source_ingestion_state (
  source_key            TEXT        PRIMARY KEY,
  last_success_at_utc   TIMESTAMPTZ,
  last_published_at_utc TIMESTAMPTZ,
  last_item_count       INTEGER     NOT NULL DEFAULT 0,
  last_window_hours     INTEGER     NOT NULL DEFAULT 72,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================
-- snapshot_candidates: 스코어링 후보 전체 저장 (랭킹 시뮬레이터용)
-- ============================================================
CREATE TABLE IF NOT EXISTS snapshot_candidates (
  snapshot_id        TEXT    NOT NULL REFERENCES snapshots(snapshot_id) ON DELETE CASCADE,
  keyword            TEXT    NOT NULL,
  keyword_normalized TEXT    NOT NULL,
  score_recency      REAL    DEFAULT 0,
  score_frequency    REAL    DEFAULT 0,
  score_authority    REAL    DEFAULT 0,
  score_velocity     REAL    DEFAULT 0,
  score_engagement   REAL    DEFAULT 0,
  score_internal     REAL    DEFAULT 0,
  total_score        REAL    DEFAULT 0,
  source_count       INTEGER DEFAULT 0,
  top_source_title   TEXT,
  top_source_domain  TEXT,
  is_manual          BOOLEAN DEFAULT FALSE,
  PRIMARY KEY (snapshot_id, keyword_normalized)
);

ALTER TABLE snapshot_candidates ADD COLUMN IF NOT EXISTS score_engagement REAL DEFAULT 0;
ALTER TABLE snapshot_candidates ADD COLUMN IF NOT EXISTS policy_delta REAL DEFAULT 0;
ALTER TABLE snapshot_candidates ADD COLUMN IF NOT EXISTS stability_delta REAL DEFAULT 0;
ALTER TABLE snapshot_candidates ADD COLUMN IF NOT EXISTS manual_delta REAL DEFAULT 0;
ALTER TABLE snapshot_candidates ADD COLUMN IF NOT EXISTS family_key TEXT;
ALTER TABLE snapshot_candidates ADD COLUMN IF NOT EXISTS family_label TEXT;
ALTER TABLE snapshot_candidates ADD COLUMN IF NOT EXISTS family_source TEXT;
ALTER TABLE snapshot_candidates ADD COLUMN IF NOT EXISTS keyword_kind TEXT;
ALTER TABLE snapshot_candidates ADD COLUMN IF NOT EXISTS version_kind TEXT;
ALTER TABLE snapshot_candidates ADD COLUMN IF NOT EXISTS internal_reason TEXT;

-- ============================================================
-- ranking_weights: 관리자 가중치 설정 (단일 행)
-- ============================================================
CREATE TABLE IF NOT EXISTS ranking_weights (
  id          INTEGER     PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  w_recency   REAL        NOT NULL DEFAULT 0.42,
  w_frequency REAL        NOT NULL DEFAULT 0.16,
  w_authority REAL        NOT NULL DEFAULT 0.10,
  w_velocity  REAL        NOT NULL DEFAULT 0.30,
  w_engagement REAL       NOT NULL DEFAULT 0.22,
  w_internal  REAL        NOT NULL DEFAULT 0.00,
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE ranking_weights ADD COLUMN IF NOT EXISTS w_engagement REAL NOT NULL DEFAULT 0.22;
INSERT INTO ranking_weights (id) VALUES (1) ON CONFLICT DO NOTHING;

-- ============================================================
-- promo_contents: 프로모션 카드 콘텐츠 (관리자 등록)
-- ============================================================
CREATE TABLE IF NOT EXISTS promo_contents (
  id             SERIAL      PRIMARY KEY,
  slug           TEXT        UNIQUE NOT NULL,
  tag            TEXT        NOT NULL DEFAULT 'INFO',
  tag_color      TEXT        NOT NULL DEFAULT '#7C3AED',
  title_ko       TEXT        NOT NULL,
  title_en       TEXT        NOT NULL,
  subtitle_ko    TEXT        NOT NULL DEFAULT '',
  subtitle_en    TEXT        NOT NULL DEFAULT '',
  body_ko        TEXT        NOT NULL DEFAULT '',
  body_en        TEXT        NOT NULL DEFAULT '',
  image_url      TEXT        NOT NULL DEFAULT '',
  gradient_from  TEXT        NOT NULL DEFAULT '#7C3AED',
  gradient_to    TEXT        NOT NULL DEFAULT '#4F46E5',
  icon_name      TEXT        NOT NULL DEFAULT 'info',
  link_url       TEXT        NOT NULL DEFAULT '',
  sort_order     INTEGER     NOT NULL DEFAULT 0,
  enabled        BOOLEAN     NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_promo_contents_enabled_sort
  ON promo_contents(enabled, sort_order ASC);

-- ============================================================
-- expert_picks: 전문가픽 콘텐츠 (관리자 수동 큐레이션)
-- ============================================================
CREATE TABLE IF NOT EXISTS expert_picks (
  id             SERIAL      PRIMARY KEY,
  title_ko       TEXT        NOT NULL,
  title_en       TEXT        NOT NULL DEFAULT '',
  body_ko        TEXT        NOT NULL,
  body_en        TEXT        NOT NULL DEFAULT '',
  body_ko_raw    TEXT        NOT NULL,
  ai_tuned       BOOLEAN     NOT NULL DEFAULT FALSE,
  image_url      TEXT        NOT NULL DEFAULT '',
  link_url       TEXT        NOT NULL DEFAULT '',
  link_domain    TEXT        NOT NULL DEFAULT '',
  author_label   TEXT        NOT NULL DEFAULT '',
  sort_order     INTEGER     NOT NULL DEFAULT 0,
  enabled        BOOLEAN     NOT NULL DEFAULT TRUE,
  view_count     BIGINT      NOT NULL DEFAULT 0,
  last_viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 낙관적 잠금용 정수 버전. TIMESTAMPTZ(마이크로초)는 JSON 왕복에서 밀리초로
-- 잘려 비교가 항상 실패하므로 updated_at 대신 이 컬럼을 사용한다.
ALTER TABLE expert_picks ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_expert_picks_enabled_sort
  ON expert_picks(enabled, sort_order DESC, created_at DESC);

-- Columns used by the indexes below, including on a fresh database.
ALTER TABLE expert_picks ADD COLUMN IF NOT EXISTS author_type TEXT NOT NULL DEFAULT 'editor';
ALTER TABLE expert_picks ADD COLUMN IF NOT EXISTS author_device_id TEXT;
ALTER TABLE expert_picks ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'visible';
-- Task 3 point-wiring fix: post_survived_24h 포인트 중복 지급 방지 플래그
ALTER TABLE expert_picks ADD COLUMN IF NOT EXISTS point_awarded_survival BOOLEAN NOT NULL DEFAULT FALSE;

-- 2026-09-13 스케일 점검: 게시 빈도 게이트(posts/route.ts)와 /posts/mine이
-- author_device_id로 매 요청 필터링하는데 인덱스가 없어 사용자 글이 쌓일수록
-- 전체 스캔이 된다. 프로덕션에는 CONCURRENTLY로 이미 적용됨(락 없이) —
-- 이 문장은 신규/로컬 환경 부트스트랩용이라 CONCURRENTLY 불필요(스키마
-- 초기화 시점엔 테이블이 비어 있고, migrate.ts가 쓰는 pooled 연결에서
-- CONCURRENTLY가 트랜잭션 풀링과 충돌할 수 있어 일부러 뺐다).
CREATE INDEX IF NOT EXISTS idx_expert_picks_author
  ON expert_picks(author_device_id, author_type, created_at DESC);

-- 2026-09-13 스케일 점검, 2026-09-14 정정: 처음엔 "latest 정렬과 /posts/top의
-- status='visible' 필터+정렬"을 이 인덱스가 커버한다고 잘못 적었다. 실제
-- latest 정렬(posts/route.ts)은 ep.id로 정렬/커서 처리해 PK가 이미 담당하고
-- 있어서 이 인덱스는 그 경로엔 안 쓰인다. status='visible' 단독 필터에는
-- 여전히 유효하지만, 지금 이 인덱스만으로 실제 이득을 보는 쿼리는 없다 —
-- status는 자주 안 바뀌는 컬럼이라 유지 비용은 낮으니 향후 created_at 정렬이
-- 필요한 경로가 생길 때를 대비해 남겨둔다(적극 정당화되는 인덱스는 아님).
CREATE INDEX IF NOT EXISTS idx_expert_picks_feed
  ON expert_picks(status, created_at DESC) WHERE status = 'visible';

-- 2026-09-14 재점검 결과 이 인덱스는 재고 대상이다(아직 안 지웠음 — 사용자
-- 확인 후 결정): (1) 실제 views 정렬 쿼리(posts/route.ts)는
-- `created_at >= NOW() - INTERVAL '30 days'`도 함께 거는데 NOW()가 IMMUTABLE이
-- 아니라 부분 인덱스 조건에 넣을 수 없어 이 인덱스로는 그 30일 창을 반영 못
-- 한다. (2) 더 근본적으로 view_count 증가 경로(expert-pick-view-tracking.ts →
-- getExpertPickById)가 author_type='editor'로 하드 필터링돼 있어 사용자 글은
-- view_count가 영구히 0이다(정렬 대상 데이터 자체가 사실상 죽어 있음 —
-- 이번 점검에서 새로 발견한 별개의 버그, 이 인덱스가 만든 문제는 아님).
-- (3) view_count는 조회마다 바뀌는 핫 컬럼인데 이 인덱스 때문에 그 UPDATE가
-- Postgres의 HOT(Heap-Only Tuple) 최적화를 못 타 조회수 갱신마다 인덱스까지
-- 다시 쓰는 비용이 계속 든다. 읽기 이득은 의심스러운데 쓰기 비용은 확실히
-- 크다 — DROP INDEX CONCURRENTLY IF EXISTS idx_expert_picks_views로 제거하는
-- 걸 권장한다(단, view_count 버그를 먼저/함께 고칠지는 별도 판단 필요).
CREATE INDEX IF NOT EXISTS idx_expert_picks_views
  ON expert_picks(view_count DESC) WHERE status = 'visible';

-- 2026-09-14 추가(F1 수정): 위 점검 후 진행한 적대적 재검토에서, 포인트 배치
-- (tier-demotion.ts)의 LIMIT+ORDER BY created_at ASC가 idx_expert_picks_feed를
-- 타면서 오히려 "지급 완료된 글까지 매번 처음부터 다시 스캔"하는 역효과를
-- 낸다는 게 드러났다(point_awarded_survival이 인덱스에 없어 힙 재확인 필요).
-- 실제로 필요한 건 "아직 지급 안 한 글만" 담는, 지급될수록 작아지는 인덱스다.
CREATE INDEX IF NOT EXISTS idx_expert_picks_survival_pending
  ON expert_picks(created_at)
  WHERE point_awarded_survival = FALSE AND author_type = 'user' AND status = 'visible';

-- 익명화된 조회 중복 방지 토큰. IP나 원문 User-Agent는 저장하지 않는다.
CREATE TABLE IF NOT EXISTS expert_pick_view_events (
  expert_pick_id INTEGER     NOT NULL,
  viewer_hash    TEXT        NOT NULL,
  bucket_start   TIMESTAMPTZ NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (expert_pick_id, viewer_hash, bucket_start)
);

CREATE INDEX IF NOT EXISTS idx_expert_pick_view_events_created_at
  ON expert_pick_view_events(created_at);

-- ============================================================
-- app_config: 앱 원격 구성 (kill switch / 공지 / 최소 지원 버전)
-- ============================================================
CREATE TABLE IF NOT EXISTS app_config (
  key        TEXT        PRIMARY KEY,
  value      JSONB       NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================
-- client_error_groups: Flutter 앱 에러 리포트 일 단위 그룹 집계
-- ============================================================
CREATE TABLE IF NOT EXISTS client_error_groups (
  day          DATE        NOT NULL,
  fingerprint  TEXT        NOT NULL,
  app_version  TEXT        NOT NULL DEFAULT '',
  platform     TEXT        NOT NULL DEFAULT '',
  os_version   TEXT        NOT NULL DEFAULT '',
  device_model TEXT        NOT NULL DEFAULT '',
  message      TEXT        NOT NULL DEFAULT '',
  sample_stack TEXT        NOT NULL DEFAULT '',
  is_fatal     BOOLEAN     NOT NULL DEFAULT FALSE,
  count        BIGINT      NOT NULL DEFAULT 0,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (day, fingerprint, app_version)
);

-- ============================================================
-- analytics_event_daily / analytics_client_daily: 익명 사용 통계 일 집계
-- ============================================================
CREATE TABLE IF NOT EXISTS analytics_event_daily (
  day         DATE   NOT NULL,
  name        TEXT   NOT NULL,
  app_version TEXT   NOT NULL DEFAULT '',
  count       BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (day, name, app_version)
);

CREATE TABLE IF NOT EXISTS analytics_client_daily (
  day         DATE NOT NULL,
  client_id   TEXT NOT NULL,
  platform    TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (day, client_id)
);

-- ============================================================
-- content_likes / content_like_events: 콘텐츠 타입 공용 좋아요 집계
-- (실시간/불타는 키워드/핫토픽/전문가픽 — 4개 타입이 이 두 테이블을 공유한다)
-- ============================================================
CREATE TABLE IF NOT EXISTS content_likes (
  content_type TEXT        NOT NULL,
  content_id   TEXT        NOT NULL,
  like_count   INTEGER     NOT NULL DEFAULT 0,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (content_type, content_id)
);

-- 익명화된 좋아요 중복 방지 토큰(IP+UA 해시). IP/UA 원문은 저장하지 않는다.
-- 한 기기가 같은 콘텐츠를 여러 번 토글해도 집계엔 항상 최대 +1로만 반영된다.
CREATE TABLE IF NOT EXISTS content_like_events (
  content_type TEXT        NOT NULL,
  content_id   TEXT        NOT NULL,
  viewer_hash  TEXT        NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (content_type, content_id, viewer_hash)
);

CREATE INDEX IF NOT EXISTS idx_content_like_events_created_at
  ON content_like_events(created_at);

-- 커뮤니티 게시판 확장 (2026-08-28)
ALTER TABLE expert_picks ADD COLUMN IF NOT EXISTS report_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE expert_picks ALTER COLUMN title_ko DROP NOT NULL;

CREATE TABLE IF NOT EXISTS device_principals (
  device_id       TEXT PRIMARY KEY,
  post_token_hash TEXT NOT NULL,
  nickname        TEXT NOT NULL,
  nickname_changed_at TIMESTAMPTZ,
  first_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  play_integrity_verdict TEXT,
  points_total    INTEGER NOT NULL DEFAULT 0,
  tier            SMALLINT NOT NULL DEFAULT 1,
  last_post_at    TIMESTAMPTZ,
  banned_until    TIMESTAMPTZ,
  banned_permanently BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2026-09-13 스케일 점검: post-token-auth.ts의 requirePostToken(글쓰기/신고/
-- 내글/기기정보 등 인증이 필요한 모든 경로)이 post_token_hash로 매번
-- 조회하는데 인덱스가 없어 전체 스캔이었다. 사실상 유니크 값이라 UNIQUE로.
CREATE UNIQUE INDEX IF NOT EXISTS idx_device_principals_token_hash
  ON device_principals(post_token_hash);

CREATE TABLE IF NOT EXISTS point_ledger (
  id            BIGSERIAL PRIMARY KEY,
  device_id     TEXT NOT NULL REFERENCES device_principals(device_id),
  action        TEXT NOT NULL,
  points        INTEGER NOT NULL,
  day_bucket    DATE NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_point_ledger_device_day ON point_ledger(device_id, day_bucket);

CREATE TABLE IF NOT EXISTS post_reports (
  id                BIGSERIAL PRIMARY KEY,
  post_id           INTEGER NOT NULL REFERENCES expert_picks(id),
  reporter_device_id TEXT NOT NULL REFERENCES device_principals(device_id),
  reason            TEXT NOT NULL,
  counts_toward_threshold BOOLEAN NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (post_id, reporter_device_id)
);

CREATE TABLE IF NOT EXISTS moderation_log (
  id          BIGSERIAL PRIMARY KEY,
  post_id     INTEGER NOT NULL REFERENCES expert_picks(id),
  from_status TEXT,
  to_status   TEXT NOT NULL,
  reason      TEXT NOT NULL,
  actor       TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- I4 fix: 일일 포인트 상한 check-then-insert 경합의 DB 레벨 백스톱.
-- points-ledger.ts의 awardPoints는 카운트·합산·삽입을 CTE 하나로 묶어 왕복
-- 사이의 경합 창을 없앴지만, 단일 문장도 READ COMMITTED이라 정확히 동시에
-- 시작한 두 문장은 서로의 미커밋 INSERT를 보지 못한다. dailyCountCap = 1인
-- 액션은 이 부분 UNIQUE 인덱스로 중복 삽입 자체를 DB에서 막고, 애플리케이션은
-- ON CONFLICT DO NOTHING으로 그 위반을 "이미 지급됨"으로 흡수한다.
--
-- dailyCountCap > 1인 액션(accurate_report=2, post_survived_24h=5)은 행 단위
-- UNIQUE로 표현할 수 없어 여기 포함하지 않는다 — 알려진 한계이며, 두 액션 모두
-- 상위 레벨에 자체 멱등 장치가 있어(post_reports의 UNIQUE(post_id,
-- reporter_device_id), expert_picks.point_awarded_survival) 초과 폭이 제한된다.
-- 조건절을 IN (...)로 쓴 이유: 앞으로 cap=1 액션이 늘면 목록만 넓히면 된다.
CREATE UNIQUE INDEX IF NOT EXISTS uq_point_ledger_once_per_day
  ON point_ledger(device_id, action, day_bucket)
  WHERE action IN ('attendance');

-- 완료되기 전 스냅샷이 공개 latest를 앞지르지 않게 한다. 기존 발행본은 호환 유지.
ALTER TABLE snapshots ADD COLUMN IF NOT EXISTS publication_status TEXT NOT NULL DEFAULT 'completed';
CREATE TABLE IF NOT EXISTS content_publish_leases (
  name TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL
);

-- 2026-10-20 영수증·flying: 앱이 발행한 트렌드 영수증과 공개 링크(/r/{code}) 열람,
-- 앱 내 공유·복사 행동을 모아 사용자별 flying 수치를 만든다.
CREATE TABLE IF NOT EXISTS receipts (
  id          BIGSERIAL PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  device_id   TEXT NOT NULL REFERENCES device_principals(device_id),
  body        TEXT NOT NULL,
  item_count  SMALLINT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_receipts_device_created ON receipts(device_id, created_at DESC);

CREATE TABLE IF NOT EXISTS receipt_opens (
  receipt_id    BIGINT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  visitor_hash  TEXT NOT NULL,
  opened_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (receipt_id, visitor_hash)
);

CREATE TABLE IF NOT EXISTS flying_shares (
  device_id    TEXT NOT NULL REFERENCES device_principals(device_id),
  content_key  TEXT NOT NULL,
  channel      TEXT NOT NULL,
  day_bucket   DATE NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (device_id, content_key, day_bucket)
);
CREATE INDEX IF NOT EXISTS idx_flying_shares_device_day ON flying_shares(device_id, day_bucket);

-- 2026-10-20 영수증에 담긴 글의 키(발행 순서). 공개 페이지가 삭제·숨김된
-- 커뮤니티 글을 가리는 데 쓴다.
ALTER TABLE receipts ADD COLUMN IF NOT EXISTS content_keys TEXT[] NOT NULL DEFAULT '{}';

-- Shared cost, concurrency and uploaded-image ownership guards.
CREATE TABLE IF NOT EXISTS resource_budget (
  bucket TEXT NOT NULL, day DATE NOT NULL, used BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, day)
);
CREATE TABLE IF NOT EXISTS resource_lease (
  key TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL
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
CREATE TABLE IF NOT EXISTS uploaded_images (
  url TEXT PRIMARY KEY, owner TEXT NOT NULL, bytes INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS uploaded_images_owner ON uploaded_images(owner);

-- One shared row tracks the current UTC day's community image writes.
CREATE TABLE IF NOT EXISTS community_upload_budget (
  singleton boolean PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  budget_day date NOT NULL,
  upload_count integer NOT NULL CHECK (upload_count >= 0),
  uploaded_bytes bigint NOT NULL CHECK (uploaded_bytes >= 0),
  device_counts jsonb NOT NULL CHECK (jsonb_typeof(device_counts) = 'object')
);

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
