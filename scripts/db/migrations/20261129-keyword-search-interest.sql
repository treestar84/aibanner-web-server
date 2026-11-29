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
