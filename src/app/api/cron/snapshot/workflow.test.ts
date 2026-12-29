import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { defaultScheduleUtcForMode, parseScheduleUtc } from "@/lib/pipeline/schedule";

const workflow = readFileSync(new URL("../../../../../.github/workflows/cron_realtime.yml", import.meta.url), "utf8");
const script = workflow.split("        run: |\n")[1].replace(/^          /gm, "");
const complete = {
  ok: true, snapshotId: "20261226_2151_KST", keywordCount: 10, totalCount: 20, candidateCount: 20,
  sourceHealth: [{ key: "rss", status: "ok", count: 25 }],
};

// 실행 중인 배포를 호출하지 않고 워크플로의 실제 셸과 jq 검사를 거친다.
function exercise(payload: unknown, code = 200, schedule = "", attempt = 1, observed?: unknown) {
  const dir = mkdtempSync(join(tmpdir(), "snapshot-workflow-"));
  try {
    const response = typeof payload === "string" ? payload : JSON.stringify(payload);
    const run = spawnSync("bash", ["-c", `
      curl() {
        if [[ "$*" = *"/snapshot/status"* && -n "$OBSERVED" ]]; then
          RESPONSE="$OBSERVED"
          CODE=200
        fi
        while [ "$#" -gt 0 ]; do
          if [ "$1" = "-o" ]; then printf '%s' "$RESPONSE" > "$2"; fi
          shift
        done
        printf '%s' "$CODE"
      }
      sleep() { :; }
      date() { printf '%s' "${Date.parse("2026-12-27T06:14:00Z") / 1000}"; }
      ${script}
    `], {
      encoding: "utf8",
      env: {
        NODE_ENV: "test", GITHUB_RUN_ID: "1234567890", GITHUB_EVENT_NAME: "schedule", PATH: process.env.PATH, OBSERVED: observed ? JSON.stringify(observed) : "", RESPONSE: response, CODE: String(code),
        SCHEDULE_EXPR: schedule, GITHUB_RUN_ATTEMPT: String(attempt),
        APP_URL: "https://example.invalid", CRON_SECRET: "hidden-secret",
        TMPDIR: dir, GITHUB_STEP_SUMMARY: join(dir, "summary"),
      },
    });
    const log = run.stdout + run.stderr + readFileSync(join(dir, "summary"), "utf8");
    assert.doesNotMatch(log, /hidden-secret|private-body/);
    return { log, status: run.status, attempts: log.match(/attempt=/g)?.length ?? 0, checks: log.match(/status-check=/g)?.length ?? 0 };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("기존 네 시각을 유지하고 다음 예약을 지난 실행도 본래 예정 시각과 비교한다", () => {
  const entries = Array.from(workflow.matchAll(/^    - cron: "([^"]+)"/gm), (m) => m[1]);
  const expected = parseScheduleUtc(undefined, defaultScheduleUtcForMode());
  assert.deepEqual(entries, expected.map(({ minute, hour }) => `${minute} ${hour} * * *`));
  assert.match(workflow, /SCHEDULE_EXPR: \$\{\{ github\.event\.schedule \}\}/);
  const onTime = exercise(complete, 200, entries[3]);
  assert.equal(onTime.status, 0, onTime.log);
  assert.match(onTime.log, /slotKst=15:10 runnerLagSec=240/);
  assert.doesNotMatch(onTime.log, /::warning::/);
  // 서버에서 가장 최근 06:10과 비교하면 4분밖에 늦지 않은 것으로 보인다.
  const late = exercise({ ...complete, triggerLagSec: 240 }, 200, entries[0]);
  assert.match(late.log, /slotKst=09:10 runnerLagSec=21840/);
  assert.match(late.log, /::warning::Scheduled run/);
  assert.equal(late.attempts, 1);
  assert.doesNotMatch(exercise(complete, 200, entries[0], 2).log, /runnerLagSec/);
  assert.doesNotMatch(exercise(complete, 200, "private-body").log, /runnerLagSec/);
});

test("워크플로가 공개 회차와 후보 저장 수를 확인하고 부분 실패·발행 공백을 경고한다", () => {
  const healthy = exercise(complete);
  assert.equal(healthy.status, 0, healthy.log);
  assert.doesNotMatch(healthy.log, /::warning::/);
  assert.match(healthy.log, /"candidateCount": 20/);
  const degraded = exercise({
    ...complete, missedSlots: 2, triggerLagSec: 900, incompleteDetails: 1, youtubeError: "private-body",
    sourceHealth: [{ key: "youtube", status: "partial", count: 4, partCount: 19, problemCount: 3, message: "private-body" }],
  });
  assert.equal(degraded.status, 0);
  assert.match(degraded.log, /::warning::Scheduled/);
  assert.match(degraded.log, /::warning::Snapshot request/);
  assert.match(degraded.log, /::warning::Missing sources/);
  assert.match(degraded.log, /::warning::Source/);
  assert.match(degraded.log, /"partCount": 19/);
  assert.match(degraded.log, /"problemCount": 3/);
  for (const status of ["disabled", "partial", "failed"]) {
    const run = exercise({
      ...complete, youtube: { status, channels: 26, failedChannels: 1, message: "private-body" },
    });
    assert.equal(run.status, 0);
    assert.match(run.log, /::warning::Source/);
    assert.match(run.log, /"failedChannels": 1/);
  }
  const noUploads = exercise({ ...complete, youtube: { status: "empty" } });
  assert.doesNotMatch(noUploads.log, /::warning::/);
  const legacy = exercise({ ok: true, snapshotId: complete.snapshotId, keywordCount: 10 });
  assert.equal(legacy.status, 0);
  assert.match(legacy.log, /::warning::Deployed/);
});

test("저장 누락이나 잘못된 성공 응답은 작업을 실패 처리하고 유료 수집을 반복하지 않는다", () => {
  for (const body of [
    { ...complete, candidateCount: 4 }, { ...complete, candidateCount: null },
    { ...complete, keywordCount: 0 }, { ...complete, ok: false }, { ...complete, snapshotId: "" },
    "<html>private-body</html>", "", {},
  ]) {
    const run = exercise(body);
    assert.equal(run.status, 1);
    assert.equal(run.attempts, 1);
    assert.match(run.log, /::error::/);
  }
});

test("인증 실패는 즉시 종료하고 일시 오류는 상태만 재확인한다", () => {
  for (const code of [401, 429, 503]) {
    const run = exercise("private-body", code);
    assert.equal(run.status, 1);
    assert.equal(run.attempts, 1);
    assert.equal(run.checks, code === 401 ? 0 : 3);
  }
});

const verified = {
  ...complete, triggerId: "1234567890", state: "published", matchedCount: 20, extra: "private-body",
};

test("응답 유실·재실행 시 같은 실행 ID와 일치하는 실제 후보만 인정한다", () => {
  for (const code of [0, 409, 429, 503]) {
    const recovered = exercise("private-body", code, "", 1, verified);
    assert.equal(recovered.status, 0, recovered.log);
    assert.equal(recovered.attempts, 1);
    assert.equal(recovered.checks, 1);
  }
  const repeated = exercise("private-body", 200, "10 0 * * *", 2, verified);
  assert.equal(repeated.status, 0);
  assert.equal(repeated.attempts, 0);
  assert.equal(repeated.checks, 1);
  for (const mismatch of [{ matchedCount: 2 }, { triggerId: "98" }, { state: "failed" }]) {
    assert.equal(exercise("", 503, "", 1, { ...verified, ...mismatch }).status, 1);
  }
});

test("동일 회차 건너뛰기는 한 번만 처리하고 임의 성공 응답은 거절한다", () => {
  for (const skipped of ["already_current", "already_published"]) {
    const run = exercise({ ok: true, skipped }, 200, "", 1, verified);
    assert.equal(run.status, 0);
    assert.equal(run.attempts, 1);
  }
  assert.equal(exercise({ ok: true, skipped: "unknown" }).status, 1);
  assert.equal(exercise("private-body", 409).attempts, 1);
  assert.match(workflow, /x-github-run-id/);
});


test("모델 사용량과 검색 횟수는 집계만 남기고 불완전한 사용량을 경고한다", () => {
  const observed = exercise({
    ...complete,
    searchHealth: { eligibility: ["empty", "ready"], tavily: [{ ordinal: 2, attempts: 18,
      successes: 18, apiKey: "private-body" }], exaReserved: 0 },
    modelUsage: { requests: 3, failures: 1, transport: { attempts: 4, retries: 1, token: "private-body" },
      quotaByScope: { keySpend: 1, extra: "private-body" }, luna: { input: 20, cached: 10, output: 5,
      missingUsage: 1, prompt: "private-body" }, error: "private-body" },
  });
  assert.equal(observed.status, 0, observed.log);
  assert.match(observed.log, /"attempts": 18/);
  assert.match(observed.log, /"cached": 10/);
  assert.match(observed.log, /"retries": 1/);
  assert.match(observed.log, /"keySpend": 1/);
  assert.match(observed.log, /::warning::Model request failure/);
});
