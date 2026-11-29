// snapshot.ts는 모듈 로드 시점에 DB 클라이언트(@/lib/db/client)를 끌어오고,
// 그쪽은 DATABASE_URL이 없으면 즉시 throw한다. 테스트에서 실제 DB에 붙지 않기
// 위해 이 파일은 retention.test.ts와 같은 소스 계약 검사 방식을 쓴다.
// (델타 계산 자체의 동작 검증은 ranking_policy.test.ts의
//  applySearchInterestDeltas / calculateSearchInterestDelta 테스트가 담당한다.)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./snapshot.ts", import.meta.url), "utf8");

test("search interest is applied after stability and before the quality policy", () => {
  const stabilityIndex = source.indexOf("const rankedWithStability =");
  const searchInterestIndex = source.indexOf("const rankedWithSearchInterest =");
  const qualityIndex = source.indexOf("const rankedWithQuality =");

  assert.ok(stabilityIndex >= 0, "rankedWithStability step not found");
  assert.ok(searchInterestIndex >= 0, "rankedWithSearchInterest step not found");
  assert.ok(qualityIndex >= 0, "rankedWithQuality step not found");
  assert.ok(
    stabilityIndex < searchInterestIndex && searchInterestIndex < qualityIndex,
    "새 델타 단계는 stability 직후 · quality 직전에 들어가야 한다",
  );
});

test("the quality step consumes the search-interest-adjusted list, not the pre-delta one", () => {
  assert.match(
    source,
    /const rankedWithQuality = rankedWithSearchInterest\b/,
    "델타를 적용해놓고 이전 배열을 계속 흘려보내면 보정이 사라진다",
  );
});

test("only the top NAVER_DATALAB_CANDIDATE_LIMIT candidates are looked up", () => {
  assert.match(source, /resolveDatalabConfig\(\)/);
  assert.match(
    source,
    /rankedWithStability\s*\n?\s*\.slice\(0, datalabConfig\.candidateLimit\)/,
    "발굴 단계에 관여하지 않도록 상위 M개로 자르는 것이 조회 전에 강제되어야 한다",
  );
});

test("a getSearchInterest failure degrades to an empty map instead of crashing the pipeline", () => {
  const block = source.match(
    /let searchInterestByKeyword[\s\S]*?const rankedWithSearchInterest/,
  );
  assert.ok(block, "search interest lookup block not found");
  assert.match(
    block![0],
    /try \{[\s\S]*?await getSearchInterest\([\s\S]*?\} catch/,
    "getSearchInterest는 throw하지 않도록 만들었지만, 파이프라인 전체가 외부 API에 인질로 잡히지 않게 호출부에서도 방어한다",
  );
  assert.match(
    block![0],
    /new Map<string, number>\(\)/,
    "실패 시 빈 맵으로 떨어져 모든 델타가 0이 되어야 한다",
  );
});

test("the lookup is skipped entirely when the candidate limit is zero", () => {
  assert.match(
    source,
    /topCandidateSurfaces\.length > 0/,
    "candidateLimit=0(기능 끄기)일 때 빈 배열로 호출하는 낭비가 없어야 한다",
  );
});

test("the run logs how many candidates were looked up and actually boosted", () => {
  // 계획 Task 3 Step 4(실제 크론 로그로 하루 호출 횟수 검증)를 하려면
  // 조회 대상 수가 로그에 남아 있어야 한다.
  assert.match(
    source,
    /console\.log\(\s*`\[snapshot\] Search interest:[\s\S]*?topCandidateSurfaces\.length/,
    "조회 대상 후보 수가 로그에 남아야 실측 호출량을 역산할 수 있다",
  );
  assert.match(
    source,
    /searchInterestDeltaByKeywordId[\s\S]{0,200}?!== 0/,
    "수집한 delta 맵은 실제로 읽혀야 한다 — 쓰기만 하고 버리면 관측값이 아니다",
  );
});


test("shadow mode and empty signals preserve the exact previous ranking", () => {
  assert.match(source, /const rankedWithSearchInterest = datalabConfig\.applyRanking && searchInterestByKeyword\.size > 0[\s\S]+?: rankedWithStability;/);
});
