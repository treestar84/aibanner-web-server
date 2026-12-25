import type { RssItem } from "./rss";

// 소스 하나의 수집 결과. 실패와 "새 글 없음"을 구분해 서버 로그에만 남긴다.
// 앱으로 나가는 응답이나 DB에는 넣지 않는다.

/** 인증 키가 없어 요청을 보내지 않은 소스. 고장이 아니므로 실패와 따로 적는다. */
export class SourceDisabledError extends Error {
  override name = "SourceDisabledError";
}

export interface SourceProblem {
  /** 피드·채널·저장소 이름 */
  readonly part: string;
  readonly reason: string;
}

export interface SourceReport {
  readonly items: RssItem[];
  readonly partCount: number;
  readonly problems: readonly SourceProblem[];
}

export type SourceStatus = "ok" | "empty" | "partial" | "failed" | "disabled";

export interface SourcePart {
  readonly name: string;
  readonly collect: () => Promise<RssItem[]>;
}

/** 여러 피드로 이뤄진 소스를 모은다. 일부가 실패해도 나머지는 쓰고, 전부 실패하면 던진다. */
export async function collectParts(
  parts: readonly SourcePart[],
  options: { gapMs?: number } = {}
): Promise<SourceReport> {
  const results: PromiseSettledResult<RssItem[]>[] = [];
  if (options.gapMs === undefined) {
    results.push(...(await Promise.allSettled(parts.map((part) => part.collect()))));
  } else {
    for (const [index, part] of parts.entries()) {
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, options.gapMs));
      results.push(...(await Promise.allSettled([part.collect()])));
    }
  }

  const problems = results.flatMap((result, index) =>
    result.status === "rejected"
      ? [{ part: parts[index].name, reason: describeError(result.reason) }]
      : []
  );
  if (parts.length > 0 && problems.length === parts.length) {
    throw new Error(`all ${parts.length} parts failed (${formatProblems(problems)})`);
  }

  const seen = new Set<string>();
  const items = results
    .flatMap((result) => (result.status === "fulfilled" ? result.value : []))
    .filter((item) => !seen.has(item.link) && seen.add(item.link));
  return { items, partCount: parts.length, problems };
}

export function describeError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 160);
}

export function formatProblems(problems: readonly SourceProblem[]): string {
  return problems.map(({ part, reason }) => `${part}: ${reason}`).join("; ");
}

export function statusOf(report: SourceReport): SourceStatus {
  if (report.problems.length > 0) return "partial";
  return report.items.length > 0 ? "ok" : "empty";
}

/**
 * 다음 회차의 수집 시작점을 앞으로 옮겨도 되는지. 절반 이상이 실패했으면 그대로 두어,
 * 소스가 되살아났을 때 놓친 글을 다시 가져온다.
 */
export function canAdvanceWindow(report: SourceReport): boolean {
  return report.problems.length * 2 < report.partCount || report.problems.length === 0;
}
