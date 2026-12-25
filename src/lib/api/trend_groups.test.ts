import assert from "node:assert/strict";
import test from "node:test";

import { splitTrendGroups } from "@/lib/api/trend_groups";

const row = (id: string, score: number, group_key?: string | null) => ({ id, score, group_key });

test("groups hold only what would have made the list, best first", () => {
  const rows = [
    row("a", 0.44),
    row("b", 0.36),
    row("c", 0.33),
    row("rc", 0.45, "dev-release"),
    row("build", 0.49, "dev-release"),
    row("patch", 0.21, "dev-release"),
  ];

  const top = splitTrendGroups(rows, 3);
  assert.deepEqual(top.ranked.map((item) => item.id), ["a", "b", "c"]);
  assert.deepEqual(top.groups, [
    { groupKey: "dev-release", items: [rows[4], rows[3]] },
  ]);
  assert.deepEqual(
    splitTrendGroups(rows, 20).groups[0]?.items.map((item) => item.id),
    ["build", "rc", "patch"]
  );
});

test("rows saved before the column existed stay in the ranking", () => {
  const rows = [row("a", 0.5), row("b", 0.4, null)];
  assert.deepEqual(splitTrendGroups(rows, 10), { ranked: rows, groups: [] });
});
