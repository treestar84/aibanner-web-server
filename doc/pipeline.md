# AI 트렌드 위젯 — 파이프라인 동작 문서

> 최종 업데이트: 2026-12-25
> 관련 코드: `src/lib/pipeline/`

---

## 개요

스냅샷 파이프라인은 하루 4회(KST 09:10 / 11:10 / 13:10 / 15:10) 자동 실행되며,
AI 관련 RSS/API 소스를 수집해 트렌드 후보 Top20을 만들고 Top10 상세 데이터를 DB에 저장합니다. 같은 크론 안에서 YouTube 추천 영상 수집도 독립적으로 실행됩니다.

```
RSS/API 수집 → 후보 추출 → AI 클러스터링 → 스코어링 → Tavily+Naver 검색 보강 → 요약 생성 → DB 저장
YouTube 채널 RSS → 영상 metadata prefix 파싱 → longform/shorts 분류 → youtube_videos 저장
```

실행 진입점: `src/app/api/cron/snapshot/route.ts`
핵심 오케스트레이터: `src/lib/pipeline/snapshot.ts`

---

## 1단계: 소스 수집 (`src/lib/pipeline/`)

### 피드 구성

RSS 피드를 4개 티어로 분류합니다. 별도 API/RSS 수집기(Product Hunt Top, Reddit, GitHub, YouTube, Techmeme 등)는 `snapshot.ts`의 `SOURCE_PLANS`에서 함께 실행됩니다. 티어는 이후 스코어링의 authority 점수에 반영됩니다.

| 티어 | 설명 | 예시 |
|---|---|---|
| `P0_CURATED` | 고품질 AI 공식 블로그 | OpenAI Blog, Anthropic Blog, HuggingFace Blog |
| `P1_CONTEXT` | AI 전문 뉴스 미디어 | TechCrunch AI, The Verge AI, LangChain Blog |
| `P2_RAW` | 한국어 AI 뉴스 | ZDNet Korea 등 |
| `COMMUNITY` | 커뮤니티/RSS | Dev.to, HackerNews AI, Towards AI |

### 특수 RSS 소스

- `Google AI (The Keyword)`: `rss.ts`의 일반 RSS 카탈로그에 `P1_CONTEXT`로 포함합니다. Google 공식 AI 발표 채널이지만 PR 성격이 있어 최상위 공식 릴리스보다 한 단계 낮게 취급합니다.
- `Techmeme Big Tech`: `techmeme_source.ts`에서 Techmeme RSS를 읽고 Google, Microsoft, Apple, Meta, Amazon, NVIDIA, OpenAI, Anthropic 등 빅테크 키워드가 포함된 항목만 `P1_CONTEXT`로 수집합니다.
- `공식 변경 기록`: `provider_changelogs_source.ts`에서 Claude API와 Gemini API의 변경 기록 문서를 읽습니다. 피드가 없는 문서라 날짜 제목 아래 항목을 나눠 읽으며, 형식이 바뀌어 날짜를 찾지 못하면 실패로 적습니다.

### 수집 조건

- **48시간 컷오프**: `pubDate` 또는 `isoDate` 기준으로 48시간 이내 아이템만 수집
  - RSS 2.0은 `pubDate`, Atom 피드는 `isoDate` 필드를 사용하므로 둘 다 확인
- **URL 기준 중복 제거**: 동일 URL 아이템은 한 번만 포함
- **오류 구분**: 실패한 피드가 있어도 전체 파이프라인은 계속 진행하되, "새 글 없음"과 "실패"를 `[sources]` 로그에서 구분합니다(`source_report.ts`). 60일 넘게 새 글이 없거나 날짜를 읽을 수 없는 피드도 실패로 적습니다
- **다시 수집**: 실패한 소스는 마지막 성공 시각을 옮기지 않으므로 다음 회차에 빠진 기간을 다시 수집합니다

### 예상 수집량

정상 동작 시 RSS와 API 수집기를 합쳐 수십~수백 개 아이템. 피드/API 가용성과 증분 윈도우에 따라 달라집니다.

### RSS 소스 운영 점검

DB나 유료 API를 사용하지 않는 읽기 전용 점검 CLI로 `RSS_FEEDS` 전체의 HTTP 응답,
XML 파싱, 항목 수, 발행일 누락 수, 최신 발행 시각과 경과 시간을 확인할 수 있습니다.

```bash
cd web-server
npm run health:sources
npm run --silent health:sources -- --json > /tmp/source-health.json
```

기본값은 동시 요청 4개, 요청당 타임아웃 8초, 최근 관찰 구간 72시간, stale 기준
14일입니다. 저빈도·주간 발행처가 최근 72시간 동안 새 글을 내지 않았더라도 최신 글이 stale
기준 안이면 `no_recent`(피드는 정상)로 구분합니다. 운영 특성에 맞춰 다음처럼 조정할 수 있습니다.

```bash
npm run health:sources -- --concurrency 4 --timeout-ms 8000 --recent-hours 72 --stale-hours 336
```

상태 의미:

- `healthy`: 최근 관찰 구간에 날짜가 있는 새 항목이 있음
- `no_recent`: HTTP와 파싱은 정상이며 최신 글도 stale 기준 안이지만 최근 새 항목은 없음
- `stale`: 최신 발행 시각이 stale 기준을 초과
- `undated` / `empty`: 유효한 발행일이 없거나 피드가 비어 있음
- `http_failure` / `parse_failure`: 요청 또는 XML 파싱 실패

경고(`no_recent`, `stale`, `undated`, `empty`, 일부 날짜 누락)는 결과에 표시하지만 종료 코드는
`0`입니다. HTTP/파싱 실패가 하나라도 있으면 종료 코드 `1`, 잘못된 CLI 옵션이나 도구 자체의
치명적 오류는 `2`를 반환하므로 정기 점검과 알림에서 장애와 콘텐츠 경고를 분리할 수 있습니다.

### YouTube 추천 영상 수집 (`youtube_recommend_source.ts`)

키워드 랭킹용 `youtube_source.ts`와 별개로, 앱의 YouTube 메뉴와 홈 YouTube 스트립에 쓰는 추천 영상 테이블을 갱신합니다.

- 채널 목록: `youtube_recommend_channels` DB 테이블에서 읽음. 관리자 `/admin`의 YouTube 수집 채널 탭에서 관리
- 피드: `https://www.youtube.com/feeds/videos.xml?channel_id={channelId}`
- 기본 수집 윈도우: 최근 72시간
- 저장 필드: `video_id`, `channel_id`, `channel_name`, `title`, `thumbnail_url`, `video_url`, `published_at`, `duration_seconds`, `video_type`
- 썸네일: `https://i.ytimg.com/vi/{videoId}/hqdefault.jpg`
- 분류:
  - URL path가 `/shorts/{id}`이면 `shorts`
  - metadata에서 `lengthSeconds` 또는 `approxDurationMs`를 읽고 180초 이하이면 `shorts`
  - 180초 초과이면 `longform`
  - metadata 파싱 실패 시 `unknown`
- oversized YouTube HTML은 전체를 읽지 않고 앞쪽 prefix만 읽어 metadata를 찾습니다. prefix 안에 duration이 있으면 분류하고, 없으면 안전하게 `unknown`으로 남깁니다.
- 기존 `unknown` 행은 기본 `longform` 피드에 포함해 레거시 데이터가 홈/YouTube 기본 목록에서 사라지지 않게 합니다.

---

## 2단계: 후보 추출 (`keywords.ts` — `extractCandidates`)

수집된 아이템의 **제목(title)** 에서 규칙 기반으로 키워드 후보를 추출합니다.

### 추출 방식

**N-gram (2~4 단어 조합)**
```
제목: "OpenAI releases GPT-4o mini for enterprise customers"

2-gram: "OpenAI releases", "releases GPT-4o", "GPT-4o mini", "mini for", ...
3-gram: "OpenAI releases GPT-4o", "releases GPT-4o mini", ...
4-gram: "OpenAI releases GPT-4o mini", ...
```
- 시작 단어 또는 끝 단어가 불용어(stopword)인 경우 제외

**패턴 매칭** (모델명, 제품명 추출)
```
CamelCase   : "ChatGPT", "DeepSeek", "LlamaIndex"
연속 대문자  : "GPT", "LLM", "RAG", "AGI"
버전 포함   : "GPT-4o", "Qwen2.5", "Claude-3.5", "Llama-3.1"
```

### 불용어 목록

```
영어: update, release, version, new, latest, using, via, open, source, github ...
한국어: 한국, 대한, 관련, 발표, 공개, 출시, 업데이트
```

### 후보 집계

동일 키워드가 여러 아이템에 등장하면 합산:
- `count`: 등장 횟수
- `domains`: 출처 도메인 집합
- `latestAt`: 가장 최근 등장 시각
- `tier`: 처음 등장한 피드의 티어

30개 아이템 기준 약 500~600개 후보 생성.

### 필터링

count 내림차순으로 정렬 후 **상위 60개**만 다음 단계로 전달합니다.
(OpenAI API 호출 1회에 처리 가능한 적정 양)

---

## 3단계: AI 클러스터링 (`keywords.ts` — `clusterKeywords`)

60개 후보를 **gpt-4o-mini 1회 호출**로 동의어 클러스터로 묶습니다.

### 목적

동일 개념의 다양한 표기를 하나의 canonical 키워드로 통일합니다.
```
"GPT 4o", "gpt-4o", "GPT4o", "ChatGPT-4o"  →  canonical: "GPT-4o"
"Sam Altman", "Altman", "Sam Altman CEO"    →  canonical: "Sam Altman"
```

### 프롬프트

```
System: AI 키워드 정규화 엔진. 동일 개념의 후보들을 클러스터로 묶어라.
        다른 모델/제품은 반드시 구분 (GPT-4o ≠ GPT-4 Turbo).
        JSON 배열로만 응답.

User: [60개 후보 목록]
```

### 출력 형식

```json
[
  { "canonical": "GPT-4o", "aliases": ["GPT 4o", "gpt-4o", "GPT4o"] },
  { "canonical": "Sam Altman", "aliases": ["Altman", "Sam Altman CEO"] }
]
```

### 키워드 ID 생성 (`slugify`)

canonical 문자열에서 stable한 ID를 생성합니다.
- 영문: 소문자 + 공백 → `_` 치환  (`"GPT-4o"` → `"gpt_4o"`)
- 한글 등 CJK: 텍스트 해시 → `kw_xxxxxxxx` 형식

---

## 4단계: 스코어링 (`scoring.ts`)

각 정규화 키워드에 4가지 가중치로 점수를 산출하고 Top 10을 선정합니다.

### 점수 계산

```
total = recency × 0.35
      + frequency × 0.35
      + authority × 0.20
      + internal × 0.10
```

| 요소 | 가중치 | 계산 방식 |
|---|---|---|
| `recency` | 0.35 | 가장 최근 등장 시각 기준 지수 감쇠 (`e^(-λt)`, λ=1/24h) |
| `frequency` | 0.35 | 등장 횟수 정규화 (전체 후보 중 상대적 비율) |
| `authority` | 0.20 | 티어별 고정값: P0=1.0, P1=0.6, P2=0.3, COMMUNITY=0.2 |
| `internal` | 0.10 | 이전 스냅샷 대비 순위 상승 시 보너스 |

### 랭킹 품질 정책 (`ranking_quality_policy.ts`)

실시간 랭킹은 기본 점수와 기존 policy/stability/manual 보정 이후, final slicing 전에 품질 reason을 계산합니다. 기본 운영값은 `PIPELINE_QUALITY_SHADOW_ONLY=1`이며 이 상태에서는 reason만 만들고 순위는 바꾸지 않습니다.

품질 정책은 추가 OpenAI/Tavily/Naver 호출 없이 저장된 후보 점수와 수집된 source item만 사용합니다. 적용 가능한 reason code는 다음과 같습니다.

| 영역 | reason 예시 | 의미 |
|---|---|---|
| freshness | `recent_source`, `structured_release`, `breakout_velocity`, `community_interest`, `reignition`, `stale_no_evidence` | 72시간 날짜 단일 조건이 아니라 최신 출처/구조화 릴리스/관심도/재점화 중 하나를 OR 증거로 평가 |
| source | `missing_relevant_source` | 키워드 anchor와 출처 제목/본문/URL/domain 관련성이 낮음 |
| generic | `generic_unanchored`, `generic_anchored`, `specific_context_protected` | `MCP server`, `AI coding agent`, `Vibe Coding` 같은 broad keyword를 맥락 기반으로 감점/보호 |
| repeat | numeric delta reason | 2~3일 breakout은 유지하고, 3일 초과 stale evergreen은 감점하되 re-ignition은 감점 완화 |

품질 감점 합계는 하한으로 bounded 처리해 자연 score를 압도하지 않습니다. 수동 키워드는 기존 manual lifecycle 외의 quality delta를 적용하지 않습니다.

#### Rollout 순서

1. `PIPELINE_QUALITY_SHADOW_ONLY=1`로 3일 이상 reason을 수집하고 정상 키워드 손상 여부를 확인합니다.
2. `PIPELINE_SOURCE_QUALITY_ENABLED=1`을 먼저 켜서 무관 topSource 감점을 관찰합니다.
3. `PIPELINE_GENERIC_CONTEXT_POLICY_ENABLED=1`을 켜서 무맥락 broad keyword 감점을 관찰합니다.
4. `PIPELINE_REPEAT_EXPOSURE_POLICY_ENABLED=1`을 켜서 3일 초과 evergreen 억제를 관찰합니다.
5. API Top20 노출 품질이 충분히 검증되면 `PIPELINE_TOP20_LIGHTWEIGHT_GUARD_ENABLED=1`을 켭니다.

Rollback은 즉시 가능합니다. `PIPELINE_QUALITY_SHADOW_ONLY=1`로 되돌리고 `PIPELINE_SOURCE_QUALITY_ENABLED=0`, `PIPELINE_GENERIC_CONTEXT_POLICY_ENABLED=0`, `PIPELINE_REPEAT_EXPOSURE_POLICY_ENABLED=0`, `PIPELINE_TOP20_LIGHTWEIGHT_GUARD_ENABLED=0`을 배포하면 품질 정책은 reason 기록 또는 기존 노출 방식으로 돌아갑니다.

### 델타 랭크

현재 스냅샷의 순위와 직전 스냅샷 순위 차이.
```
delta_rank = 이전순위 - 현재순위   (양수 = 상승, 음수 = 하락, 0 = 유지)
is_new = true  (이전 스냅샷에 없던 키워드)
```

---

## 소식 구분과 근거 (`topic_identity.ts`, `evidence_match.ts`)

- **이름표**: 이름을 낱말·버전·회사로 나눠 비교합니다. 띄어쓰기, 한글/영문 표기, 회사 이름 유무만 다르면 같은 소식입니다. 버전, 등급(Pro/Flash 등), 제품 낱말, 회사가 다르면 다른 소식입니다. 판단할 수 없으면 묶지 않습니다.
- **근거 기사**: 제목에 이름이 그대로 있는 글만 바로 근거로 씁니다. 요약에 스치거나 낱말이 흩어진 글은 키워드를 뽑은 AI가 그 제목을 지목했을 때만 씁니다. 번호가 다른 글은 쓰지 않습니다.
- **오래 떠 있는 소식**: 번호를 뺀 제품 계열로 셉니다(`topic_history.ts`). 번호만 바뀌며 매일 올라오는 도구가 매번 처음으로 계산되지 않습니다.

---

## 5단계: 외부 검색 보강 (`search_budget.ts`, `tavily.ts`, `naver_search.ts`)

Top 10을 세 가지로 나눕니다(`snapshot.ts`의 `planTopicWork`).

| 구분 | 조건 | 유료 검색 | 요약 |
|---|---|---|---|
| 이어 쓰기 | 최근 회차에 같은 소식이 있고 새 기사가 없음 | 0회 | 그대로 |
| 다시 쓰기 | 새 기사가 나왔고, 요약이 24시간을 넘었거나 근거가 하나도 겹치지 않음 | 0회 | 회차마다 최대 3개 |
| 새 소식 | 위에 해당하지 않음 | 1~2회 | 새로 씀 |

- **회차별 한도**: Tavily가 알려 주는 남은 한도를 다음 달 1일까지 남은 회차로 나눕니다. 최근 7일 동안 실제로 실행된 횟수를 씁니다.
- **나누는 순서**: 순위대로 모두 1회씩 먼저 쓰고, 남으면 원본 기사가 부족한 소식에 한 번 더 씁니다. 원본 기사가 서로 다른 3곳 이상에서 나왔으면 커뮤니티·영상·자료 검색 1회만 합니다.
- **한도를 다 쓴 때**: Exa로 회차마다 최대 10회 검색합니다. 둘 다 없으면 원본 기사만으로 씁니다.
- 로그: `[snapshot] Topic plan: new=…, refresh=…, reuse=…; paid searches=쓴 양/한도`

Naver 보강은 자격 증명이 있을 때만 새 소식에 실행합니다.

| 타입 | Naver 엔드포인트 | 기본 수집 수 |
|---|---|---|
| `news` | `/v1/search/news.json` | 2개 |
| `social` | `/v1/search/blog.json` | 2개 |
| `social` | `/v1/search/cafearticle.json` | 2개 |

각 소스 카드에는 title, url, domain, publishedAt, snippet, imageUrl이 포함됩니다.

---

## 6단계: OG 이미지 추출 (`og-parser.ts`)

Tavily가 imageUrl을 제공하지 않은 소스에 대해 OG 이미지를 추가로 추출합니다.

### 처리 방식

```
1순위: Tavily가 제공한 imageUrl 사용
2순위: 해당 URL의 <meta property="og:image"> 추출
3순위: favicon
4순위: 기본 이미지 (/images/default-thumbnail.png)
```

- 키워드당 최대 15개 URL에 대해 처리
- `concurrency=5`로 병렬 처리

---

## 7단계: 요약 생성 (`topic_summary.ts`, `article_text.ts`)

근거 기사로 **gpt-6-luna**(`OPENAI_SUMMARY_MODEL`)가 한국어·영어 요약과 태그를 한 번에 씁니다.

- **재료**: 근거 기사의 제목·발췌문과, 원문 페이지에서 직접 읽은 본문 최대 2개. 직접 읽지 못한 글에만 Jina Reader를 씁니다.
- **내용**: 첫 문장은 무엇인지, 이어서 바뀐 점·숫자·쓸 수 있는 조건. 자료에 없는 내용은 쓰지 않습니다.
- **검사**: 너무 짧거나 길면, 또는 "자료에 없다" 같은 말이 섞이면 한 번 다시 씁니다.
- **실패**: 이전 요약이 있으면 그대로 두고, 새 소식이면 대표 기사 제목을 보여 준 뒤 다음 회차에 다시 씁니다.

---

## 8단계: DB 저장 (`snapshot.ts` → `queries.ts`)

처리된 데이터를 Neon Postgres에 저장합니다.

### 저장 테이블

```
snapshots       : 스냅샷 메타 (ID, 업데이트 시각, 다음 업데이트 시각)
keywords        : Top 10 키워드 + 점수 + 요약 + top source
sources         : 키워드별 소스 카드 (news/social/data, 최대 8개/타입)
keyword_aliases : canonical/ko/en alias 저장, 검색 join에 사용
youtube_videos  : 추천 YouTube 영상(title/thumbnail/duration/type)
manual_youtube_links : 관리자 수동 YouTube 큐레이션
youtube_recommend_channels : 추천 영상 수집 대상 채널
```

### 스냅샷 ID 형식

```
20260223_0900_KST   (YYYYMMDD_HHMM_KST)
```

---

## 전체 비용 추정 (스냅샷 1회)

| 항목 | 호출 수 | 비고 |
|---|---|---|
| gpt-6-luna 요약 | 새 소식 + 다시 쓰기 최대 3 | 요약 1건에 약 $0.0006 |
| gpt-4o-mini | 키워드 추출·번역·관련성 판정 | 묶음 호출 |
| Tavily Search | 새 소식마다 1~2회 | 회차별 한도 안에서만 |
| Exa Search | 최대 10회 | Tavily 한도가 없을 때만 |
| 기사 본문·OG 이미지 | HTTP 요청 | 비용 없음 |

---

## 실행 방법

### 로컬 수동 실행

```bash
curl -X GET http://localhost:3000/api/cron/snapshot \
  -H "Authorization: Bearer <CRON_SECRET>"
```

### 정기 실행과 수동 복구

`vercel.json`의 정적 예약 `realtime-news`가 매일 09:10, 11:10, 13:10, 15:10 KST에
`GET /api/cron/snapshot/scheduled`를 호출합니다. Hobby에서는 시작 시각이 각 예약 뒤
15분 범위 안에서 분산되며 서비스 지연이 추가될 수도 있습니다. 운영 환경의
`CRON_SECRET`과 예약 정보가 모두 유효해야 합니다. 지난 구간의 요청으로 다음 회차를 만들지 않습니다.

`.github/workflows/cron_realtime.yml`은 main에서 수동 복구 전용입니다. 실행 전에
`snapshot_runs`의 구간과 `snapshot_triggers`의 도착 기록을 확인합니다. 처리 중이거나 이미 시도한
구간을 다시 생성하지 않습니다. 전송 결과만 불분명할 때는 실행 ID로 상태만 확인합니다.
GitHub의 `APP_URL`, `CRON_SECRET`은 수동 복구에 계속 사용합니다.

`scripts/db/migrations/20261230-snapshot-run-report.sql`을 먼저 적용합니다.
`snapshot_runs.run_report`에는 발행 결과와 모델·검색·수집 집계만 기록합니다.
기존 행은 비어 있으며 집계 저장 실패가 재발행을 유발하지 않습니다.

### DB 마이그레이션

```bash
npm run db:migrate
```

---

## 알려진 한계 및 개선 방향

| 한계 | 원인 | 개선 방향 |
|---|---|---|
| P0_CURATED 피드 수집 불안정 | 일부 블로그 RSS URL 만료/변경 | 주기적 URL 검증 자동화 |
| 한국어 키워드 ID 가독성 낮음 | slugify가 CJK 제거 → 해시 사용 | 로마자 표기 변환 or UUID |
| 영문 키워드 편향 | 한국어 n-gram 추출 미지원 | 형태소 분석기 연동 (mecab/kiwi) |
