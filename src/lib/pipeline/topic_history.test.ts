import assert from "node:assert/strict";
import test from "node:test";

import { buildSeriesHistory, indexRanksByTopic } from "./topic_history";
import { parseTopicIdentity } from "./topic_identity";

test("이름표나 표기가 바뀌어도 지난 순위를 찾는다", () => {
  const ranks = indexRanksByTopic([
    { keyword: "Claude Code Skills", rank: 3 },
    { keyword: "Claude Opus 5.5", rank: 1 },
  ]);
  assert.equal(ranks.get(parseTopicIdentity("클로드 코드 스킬").key), 3);
  assert.equal(ranks.get(parseTopicIdentity("Claude Opus 5.6").key), undefined);
});

test("번호만 바뀌는 도구는 이어서 세고, 새 정식 버전은 새로 센다", () => {
  const history = buildSeriesHistory([
    [{ keyword: "Codex CLI 0.163.1", rank: 4 }, { keyword: "Claude Opus 5.5", rank: 2 }],
    [{ keyword: "Codex CLI 0.157.0", rank: 7 }, { keyword: "Claude Opus 5.5", rank: 1 }],
    [{ keyword: "Codex CLI 0.150.2-alpha.3", rank: 9 }],
  ]);
  assert.deepEqual(history("Codex CLI 0.170.2"), { appearances: 3, previousRank: 4 });
  assert.deepEqual(history("Claude Opus 5.5"), { appearances: 2, previousRank: 2 });
  assert.deepEqual(history("Claude Opus 5.6"), { appearances: 0, previousRank: null });
});
