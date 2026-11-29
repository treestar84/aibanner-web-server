# 네이버 데이터랩 검색량 연동 — 실시간 키워드 신뢰성 보완 계획 (v2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **Status:** 설계만 완료, 구현 미착수. 사용자 승인 후 Task 1부터 순서대로 진행.
> **v2 변경 사유:** 실측 쿼터(1,000/일) 확인, 크론 4회/일 구조에서 프로세스 간 캐시 미공유 문제 반영, DB 영속 저장으로 설계 전환, 델타 기반 랭킹 반영 방식으로 수정.

**Goal:** "실시간" 탭이 발생 직후(표본 1~2건) 소스만으로 순위를 매겨 노이즈에 취약한 문제를, 네이버 데이터랩 검색어트렌드 API로 얻은 실제 검색 관심도를 **기존 랭킹 결과에 후처리 보정(delta)**으로 반영해 보완한다. 동시에 검색 관심도 데이터를 DB에 장기 보관해 (a) 크론 4회/일 간 중복 API 호출을 막는 캐시, (b) 향후 Flutter UI에 "지금 이 정도 검색되고 있어요" 형태로 노출할 데이터 자산, 두 목적을 동시에 만족시킨다.

**Architecture:**
- 기존 `naver_search.ts`(검색 API, 콘텐츠 수집용) 옆에 신규 `naver_datalab.ts`(검색어트렌드 API, 관심도 지수용) 클라이언트 추가. 완전히 다른 엔드포인트(`/v1/datalab/search`)와 응답 형태이므로 별도 모듈로 분리.
- 신규 Postgres 테이블 `keyword_search_interest`에 키워드별 일자별 관심도 지수를 저장. 이 테이블이 **캐시 역할(오늘 이미 조회했는지 확인)**과 **이력 저장 역할(장기 보관, 향후 UI)**을 겸한다.
- `snapshot.ts`의 기존 델타 파이프라인(`calculateKeywordPolicyDelta` → `calculateStabilityDelta` 순서로 `applyInternalDelta`) 뒤에 `calculateSearchInterestDelta` 단계를 추가. **기존 스코어링 가중치(`ScoreWeights`)는 건드리지 않는다** — 검색 관심도는 이미 계산된 `score.total`에 작은 보정치(±0.0x 스케일)를 더하는 방식으로만 개입해, "원래 시스템 유지 + 조정만 반영"이라는 요구사항을 그대로 만족.
- 델타 계산 대상은 **매 크론 실행 시 이미 스코어링을 마친 후보군의 상위 M개**(예: `dedupedRanked` 또는 `rankedWithHistory` 상위 20개)로 제한 — 발굴 단계에는 관여하지 않고, 이미 추려진 상위 후보만 검증.

**Tech Stack:** 기존 스택 그대로 (Next.js route handler 내부 pipeline 모듈, `fetch`, Postgres 마이그레이션 패턴, `node:test`). 신규 외부 의존성 없음. 기존 등록된 Naver 개발자 앱(`ai-news`, Client ID `k4uAYyF8KFf6o4W6CGMS`)의 데이터랩 API 활성화 상태 그대로 재사용.

## 확인된 제약 조건 (실측)

| 항목 | 값 | 출처 |
|---|---|---|
| 데이터랩 API 일일 허용량 | **1,000회/일** (현재 0/1000 사용) | 사용자 제공 Naver 개발자센터 대시보드 스크린샷 |
| 검색 API 일일 허용량 | 25,000회/일 (현재 30/25000) — 이번 작업과 무관, 참고용 | 〃 |
| 요청당 최대 keywordGroups | 5개 (그룹당 1키워드로 쓰면 호출 1회 = 키워드 5개 조회) | [ncloud 공식 문서](https://docs.ncloud.com/ko/naveropenapi_v3/search-trend/trend.html) |
| 날짜 구간과 쿼터의 관계 | 요청 1회 = 쿼터 1 소진, **구간 길이(1일~수개월)는 쿼터 소진량과 무관** — 구간을 넓게 잡아도 추가 비용 없음 | API 설계 특성 (구현 후 실측으로 재확인 권장) |

**쿼터 여유도 계산**: 크론 4회/일 × 회당 후보 상위 20개 = 최악의 경우(캐시 미스 100%) 80개 키워드/일 → `ceil(80/5) = 16`회 호출/일. 1,000회 한도 대비 **1.6%만 소진** — 쿼터 자체는 병목이 아님. 진짜 문제는 아래 "핵심 이슈"에 서술.

## 핵심 이슈: 4회/일 크론 간 캐시 미공유

크론이 서버리스 함수 또는 독립 프로세스로 실행된다고 가정하면(Vercel Cron / 별도 워커 등, 정확한 실행 방식은 구현 착수 시 재확인), **인메모리 캐시(v1 설계)는 매 실행마다 초기화**되어 같은 날 같은 키워드가 4번 연속 조회되는 낭비를 막지 못한다. 쿼터는 여유 있지만(위 계산상 문제 없음), 그래도 불필요한 외부 호출은 줄이는 게 맞고 — 무엇보다 **"오늘 이미 조회한 값"을 DB에 안 남기면 장기 보관/UI 노출 요구사항 자체를 못 만족**하므로, 처음부터 DB 캐시로 설계한다.

---

## Task 1: DB 스키마 — `keyword_search_interest`

**Files:**
- Modify: `src/lib/db/schema.sql`
- New: `src/lib/db/schema.test.ts`에 케이스 추가 (파일 있으면 확장)

**Interfaces:**
```sql
CREATE TABLE IF NOT EXISTS keyword_search_interest (
  keyword_text   TEXT NOT NULL,        -- datalab에 보낸 정규화된 키워드 표면형 (item.keyword.keyword 기준)
  interest_date  DATE NOT NULL,        -- 이 관심도 지수가 가리키는 날짜 (KST 기준)
  ratio          NUMERIC(6,3) NOT NULL,-- 네이버 응답 원본 0~100 상대 지수 (재가공은 조회 시점에)
  fetched_at     TIMESTAMPTZ NOT NULL DEFAULT now(), -- 이 행을 API로 실제 조회/갱신한 시각
  PRIMARY KEY (keyword_text, interest_date)
);

CREATE INDEX IF NOT EXISTS idx_keyword_search_interest_fetched_at
  ON keyword_search_interest (keyword_text, fetched_at DESC);
```

- `interest_date`(값이 가리키는 날짜) vs `fetched_at`(실제 호출 시각)을 분리한 이유: 오늘 이미 호출했는지 판단은 `fetched_at`으로, 시계열 조회/UI 노출은 `interest_date`로 — 목적이 다름.
- 이 테이블 하나로 "오늘 이미 조회했나?" 캐시 체크와 "최근 30일 추이" 조회를 모두 처리.

- [ ] **Step 1: 스키마 계약 테스트 작성** (기존 `schema.test.ts` 패턴 그대로 — `CREATE TABLE IF NOT EXISTS keyword_search_interest`, PK, 컬럼 타입 정규식 매칭)
- [ ] **Step 2: `schema.sql`에 테이블 추가**, 마이그레이션 적용

---

## Task 2: 데이터랩 API 클라이언트 (`naver_datalab.ts`)

**Files:**
- New: `src/lib/pipeline/naver_datalab.ts`
- New: `src/lib/pipeline/naver_datalab.test.ts`
- Modify: `.env.example`

**Interfaces:**
```typescript
// 상위 후보 키워드 목록을 받아, "오늘 아직 조회 안 한 것"만 API로 채우고
// 전체(캐시 + 신규)에 대한 최신 관심도 지수(0~1 스케일)를 반환한다.
export async function getSearchInterest(
  candidateKeywords: string[]
): Promise<Map<string, number>>
```

내부 흐름:
1. `SELECT keyword_text, ratio FROM keyword_search_interest WHERE keyword_text = ANY($1) AND fetched_at >= $today_start_kst` — 오늘 이미 조회된 키워드는 DB 값 재사용, API 호출 대상에서 제외.
2. 남은(캐시 미스) 키워드를 5개씩 청크로 나눠 `POST /v1/datalab/search` 호출 (`startDate`는 오늘로부터 30일 전, `endDate`는 오늘, `timeUnit: "date"`, 그룹당 키워드 1개).
3. 응답으로 받은 **전체 날짜 구간의 데이터를 전부** `keyword_search_interest`에 upsert (`ON CONFLICT (keyword_text, interest_date) DO UPDATE SET ratio = EXCLUDED.ratio, fetched_at = now()`) — 여기서 과거 이력이 쌓임 (쿼터 추가 비용 없이).
4. 각 키워드의 최신(가장 최근 날짜, 0이 아닌) 값을 `/100`으로 스케일해 반환 맵에 채움.
5. 실패(HTTP 에러, 네트워크 에러, credentials 없음)는 모두 삼키고 해당 키워드는 맵에서 생략 — 호출부는 없는 키워드를 "관심도 신호 없음"으로 처리(감점 아님).

- [ ] **Step 1: 실패 테스트** — (a) 캐시 히트 시 API 미호출 확인 (b) 5개 초과 시 청크 분할 확인 (c) API 에러 시 throw 없이 부분 결과 반환 확인 (d) upsert로 과거 이력이 여러 행 쌓이는지 확인
- [ ] **Step 2: 최소 구현**
- [ ] **Step 3: env 변수 정리** — `NAVER_DATALAB_ENABLED`(기본 false), `NAVER_DATALAB_HISTORY_DAYS`(기본 30), `NAVER_DATALAB_CANDIDATE_LIMIT`(기본 20, 크론당 조회 대상 상위 몇 개인지)

---

## Task 3: 랭킹 델타 반영 (`ranking_policy.ts` + `snapshot.ts`)

**Files:**
- Modify: `src/lib/pipeline/ranking_policy.ts` (신규 `calculateSearchInterestDelta` 함수 추가 — 기존 `calculateKeywordPolicyDelta`/`calculateStabilityDelta` 바로 옆)
- Modify: `src/lib/pipeline/ranking_policy.test.ts`
- Modify: `src/lib/pipeline/snapshot.ts` (기존 델타 적용 체인에 한 단계 추가, `src/lib/pipeline/snapshot.ts:1092` 부근 `calculateStabilityDelta` 적용 직후)

**Interfaces:**
```typescript
// ranking_policy.ts
export function calculateSearchInterestDelta(
  item: { score: { total: number } },
  interestRatio: number | undefined // 0~1, undefined = 데이터 없음
): number {
  if (interestRatio == null) return 0; // 데이터 없음 → 감점 없이 그대로
  // 관심도가 높을수록 소폭 가산, 최대 +0.05 수준 (기존 policy/stability delta와 비슷한 크기)
  return parseFloat((interestRatio * 0.05).toFixed(4));
}
```

`snapshot.ts` 통합:
```typescript
// calculateStabilityDelta 적용 직후, dedupedRanked/rankedWithStability 기준 상위 M개만
const topCandidateSurfaces = rankedWithStability
  .slice(0, NAVER_DATALAB_CANDIDATE_LIMIT)
  .map((item) => item.keyword.keyword);
const searchInterestByKeyword = await getSearchInterest(topCandidateSurfaces);

const rankedWithSearchInterest = rankedWithStability
  .map((item) => {
    const interest = searchInterestByKeyword.get(item.keyword.keyword);
    const delta = calculateSearchInterestDelta(item, interest);
    return applyInternalDelta(item, delta);
  })
  .sort((a, b) => b.score.total - a.score.total);
```

- 상위 M개 밖의 후보는 애초에 검색 관심도를 조회하지 않음 — "발굴엔 관여 안 함" 요구사항을 코드 레벨에서 강제.
- `getSearchInterest` 실패/타임아웃 시에도 파이프라인이 멈추지 않게 try/catch로 감싸고, 실패 시 빈 맵으로 처리(델타 전부 0).

- [ ] **Step 1: `ranking_policy.test.ts`에 `calculateSearchInterestDelta` 단위 테스트** (데이터 없음→0, 값 있음→비례 가산, 최대치 클램프)
- [ ] **Step 2: 구현**
- [ ] **Step 3: `snapshot.ts` 통합 + 통합 테스트** (상위 후보 순위가 검색 관심도로 실제 바뀌는 e2e 케이스)
- [ ] **Step 4: 실제 크론 로그로 하루 호출 횟수 확인** — 설계 계산(하루 16~50회 수준)과 실측이 맞는지 검증

---

## Task 4: 장기 보관 활용 — Flutter UI 노출 (별도 세션, 이번 구현 범위 밖)

Task 1~3만으로 `keyword_search_interest` 테이블에 30일 치 이력이 자연스럽게 쌓이므로, 이후 별도 작업으로:
- 공개 API에 키워드별 최근 검색 관심도(또는 추이 스파크라인용 배열) 필드 추가 — 기존 `KeywordDetail` 응답 확장 후보
- Flutter `keyword_detail_screen.dart`에 "🔍 최근 검색 관심도 ▁▂▅▇" 형태 배지/스파크라인 UI 추가
- **주의**: 데이터랩은 절대 검색 횟수가 아니라 **0~100 상대 지수**(구간 내 최고점 기준 정규화)이므로, "실제로 N회 검색됨" 같은 절대 수치로 표현하면 오해 소지 있음 — "관심도 지수" 또는 상대적 표현("평소 대비 급상승") 위주로 문구 설계 필요.
- 이 Task는 이번 계획 승인 범위에 포함하지 않음 — Task 1~3 완료 및 실운영 검증 후 별도 논의.

---

## Open Questions (구현 착수 전 확인 필요)

1. 크론 실행 방식이 정말 매번 독립 프로세스인지(→ DB 캐시 필요성 재확인), 혹은 장기 실행 워커라면 인메모리 캐시로도 충분한지 — `package.json`/배포 설정(Vercel Cron vs 별도 스케줄러) 확인.
2. `interest_date`의 timezone 처리 — 네이버 데이터랩 응답의 날짜가 KST 기준인지 확인 필요(한국 서비스이므로 KST일 가능성 높으나 실측 확인).
3. `NAVER_DATALAB_CANDIDATE_LIMIT` 기본값(제안 20)이 실제 "실시간" 탭 노출 개수와 맞는지 — Flutter 쪽 실시간 탭이 몇 개까지 보여주는지 확인 후 M값 정합.


## 2026-11-29 통합 후보

- 기본값은 OFF다. 실시간 경로에서 명시적으로 활성화한 경우에만 SQL이나 DataLab을 호출한다.
- 별도 환경에서 `scripts/db/migrations/20261129-keyword-search-interest.sql`만 적용한 후 모의 공급자와 랭킹 차이를 확인한다.
- 조회 대상은 최대 20개, 한 실행에서 최대 4개 HTTP 요청이며 DB 캐시 조회·API·저장에 총 6초를 배정한다.
- DB 캐시에 접근할 수 없으면 공급자 호출을 건너뛴다. 유효한 값이 없으면 기존 랭킹 점수를 유지한다.
- 초기 운영 활성화 전 이전 랭킹과 상위권 변동량을 비교한다. 동작 중지에는 기존 환경 변수의 값을 다시 OFF로 배포한다.


## 운영 검토 결과

- `NAVER_DATALAB_ENABLED`를 켜면 먼저 관찰만 한다. 랭킹 반영은 `NAVER_DATALAB_APPLY_RANKING=1`을 별도로 요구한다.
- 일부 배치 오류, 불완전한 응답, 제한 시간 초과, 캐시 저장 실패 시 그 실행의 보정값을 모두 버린다.
- API 응답은 조회 구간의 상대값이다. 여러 배치와 캐시의 값으로 실제 순위에 일관된 변화가 생기는지 스테이징에서 확인한다.
- 기존 개발자센터 Search Trend API 지원은 2027년 6월 30일 종료 예정이다. 현재 앱의 기존 키 권한과 NAVER API HUB 이관 경로를 별도로 검증한다.
