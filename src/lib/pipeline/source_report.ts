import { mapWithConcurrency } from "./concurrency";
import { publicHttpUrl } from "../safe-fetch";
import type { RssItem } from "./rss";

// 원본 진단은 서버 로그에만 남기고, 회차 보고서에는 정해진 집계만 전달한다.

/** 인증 키가 없어 요청을 보내지 않은 소스. 고장이 아니므로 실패와 따로 적는다. */
export class SourceDisabledError extends Error {
  override name = "SourceDisabledError";
}

export interface SourceProblem {
  /** 피드·채널·저장소 이름 */
  readonly part: string;
  readonly reason: string;
}

export class AllPartsFailed extends Error {
  constructor(readonly problems: readonly SourceProblem[], readonly activity?: CollectionActivity) {
    super(`all ${problems.length} parts failed (${formatProblems(problems)})`);
  }
}

/** Store only a closed set of reason codes, never exception text or URLs. */
export function sourceFailureCounts(reasons: readonly string[]): Record<string, number> | undefined {
  if (!reasons.length) return undefined;
  const counts: Record<string, number> = {};
  for (const reason of reasons) {
    const status = /\bHTTP ([45]\d\d)\b/i.exec(reason);
    let code = "other";
    if (status) code = "http_" + status[1];
    else if (/timeout|timed out|aborted/i.test(reason)) code = "timeout";
    else if (/configuration changed/i.test(reason)) code = "configuration";
    else if (/empty .*document/i.test(reason)) code = "empty_document";
    else if (/exceeds limit/i.test(reason)) code = "size_limit";
    else if (/mismatch|invalid|content type|json|xml|no valid/i.test(reason)) code = "invalid_response";
    else if (/network|fetch failed|socket|ECONN|ENOTFOUND/i.test(reason)) code = "network";
    if (reason.startsWith("KORAIA page ")) code = "page_" + code;
    if (reason.startsWith("KORAIA API ")) code = "api_" + code;
    counts[code] = (counts[code] ?? 0) + 1;
  }
  return counts;
}

/** 요청별 원문, 계정, 주소, 예외를 보관하지 않는다. 실패한 회차도 같은 단위로 센다. */
export interface CollectionActivity {
  attempts: number;
  retried: number;
  first503: number;
  retryHttpOk: number;
  recovered: number;
  retryDeferred: number;
  retryDelayMs: number;
  timedOut: number;
  neverStarted: number;
  emptyFeed: number;
  noRecent: number;
  fullPages: number;
  possibleTruncation: number;
  windowExceeded?: number;
}

export interface SourceReport {
  readonly activity?: CollectionActivity;
  readonly items: RssItem[];
  readonly partCount: number;
  readonly successfulChannels?: readonly { channelId: string; count: number; latest: string | null }[];
  readonly problems: readonly SourceProblem[];
}

export type SourceStatus = "ok" | "empty" | "partial" | "failed" | "disabled";

/** Only fixed configuration keys and counters. Never include URLs, titles or response text. */
export interface SourceSample {
  http?: number;
  firstHttp?: number;
  retryDelayMs?: number;
  retryDeferred?: boolean;
  timedOut?: boolean;
  releasePage?: "short" | "full" | "possibly_truncated";
  attempts?: number;
  raw?: number;
  dated?: number;
  emptyDocument?: boolean;
}

export function sourceOutcome(sample: SourceSample, accepted: number, failed: boolean) {
  if (sample.emptyDocument) return "empty_document";
  if (failed) return "failed";
  if (accepted) return "accepted";
  if (sample.raw === 0) return "empty_feed";
  return sample.dated === 0 ? "no_recent" : "filtered";
}

export interface SourcePart {
  readonly healthKey?: string;
  readonly name: string;
  readonly collect: (sample: SourceSample) => Promise<RssItem[]>;
}

/** 여러 피드로 이뤄진 소스를 모은다. 일부가 실패해도 나머지는 쓰고, 전부 실패하면 던진다. */
export async function collectParts(
  parts: readonly SourcePart[],
  options: { gapMs?: number; concurrency?: number; measure?: boolean } = {}
): Promise<SourceReport> {
  const activity: CollectionActivity | undefined = options.measure ? {
    attempts: 0, retried: 0, first503: 0, retryHttpOk: 0, recovered: 0,
    retryDeferred: 0, retryDelayMs: 0, timedOut: 0, neverStarted: 0,
    emptyFeed: 0, noRecent: 0, fullPages: 0, possibleTruncation: 0,
  } : undefined;
  const successful = new Map<string, { channelId: string; count: number; latest: string | null }>();
  const collect = async (part: SourcePart) => {
    const started = Date.now();
    const sample: SourceSample = {};
    let accepted: RssItem[] | undefined;
    try {
      accepted = await part.collect(sample);
      if (part.healthKey) {
        const latest = accepted.reduce((ts, item) => Math.max(ts, +item.publishedAt), 0);
        successful.set(part.healthKey, { channelId: part.healthKey, count: accepted.length,
          latest: latest ? new Date(latest).toISOString() : null });
      }
      return accepted;
    } catch (err) {
      const status = err instanceof Error && /HTTP (\d{3})\b/.exec(err.message);
      if (status) sample.http = Number(status[1]);
      if (activity && err instanceof Error && err.name === "TimeoutError") sample.timedOut = true;
      throw err;
    } finally {
      if (activity) {
        const attempts = sample.attempts ?? 0;
        activity.attempts += attempts;
        if (sample.firstHttp === 503) activity.first503++;
        if (attempts > 1) {
          activity.retried++;
          if (sample.http && sample.http >= 200 && sample.http < 300) activity.retryHttpOk++;
          // 빈 피드는 정상 복구다. 200이어도 파싱/채널 검사가 실패하면 복구가 아니다.
          if (accepted) activity.recovered++;
        }
        if (sample.retryDeferred) activity.retryDeferred++;
        activity.retryDelayMs += sample.retryDelayMs ?? 0;
        if (sample.timedOut) activity.timedOut++;
        if (!attempts) activity.neverStarted++;
        if (accepted && !accepted.length) {
          if (sample.raw === 0) activity.emptyFeed++;
          else if (sample.dated === 0) activity.noRecent++;
        }
        if (sample.releasePage === "possibly_truncated") activity.possibleTruncation++;
        if (sample.releasePage && sample.releasePage !== "short") activity.fullPages++;
      }
      if (part.healthKey) console.info("[source-part]", JSON.stringify({
        source: part.healthKey, ...sample, durationMs: Date.now() - started, accepted: accepted?.length ?? 0,
        state: sourceOutcome(sample, accepted?.length ?? 0, !accepted),
        ...(accepted && { successAt: new Date().toISOString() }),
      }));
    }
  };
  const results: PromiseSettledResult<RssItem[]>[] = [];
  if (options.gapMs === undefined && options.concurrency !== undefined) {
    results.push(...(await mapWithConcurrency(parts, options.concurrency, collect)));
  } else if (options.gapMs === undefined) {
    results.push(...(await Promise.allSettled(parts.map(collect))));
  } else {
    for (const [index, part] of parts.entries()) {
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, options.gapMs));
      results.push(...(await Promise.allSettled([collect(part)])));
    }
  }

  const problems = results.flatMap((result, index) =>
    result.status === "rejected"
      ? [{ part: parts[index].name, reason: describeError(result.reason) }]
      : []
  );
  if (parts.length > 0 && problems.length === parts.length) {
    throw new AllPartsFailed(problems, activity);
  }

  const seen = new Set<string>();
  const items = results
    .flatMap((result) => (result.status === "fulfilled" ? result.value : []))
    .filter((item) => !seen.has(item.link) && seen.add(item.link));
  return { items, partCount: parts.length, problems, ...(activity && { activity }),
    ...(successful.size && { successfulChannels: Array.from(successful.values()) }) };
}

export function describeError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error))
    .replace(/https?:\/\/[^\s]+/gi, "[url]")
    .replace(/\b(Bearer\s+|(?:token|api[_-]?key|secret|password)\s*[:=]\s*)\S+/gi, "$1[redacted]")
    .replace(/\s+/g, " ").slice(0, 160);
}

export function formatProblems(problems: readonly SourceProblem[]): string {
  return problems.map(({ part, reason }) => `${part}: ${reason}`).join("; ");
}

/** 모든 수집기에서 순위와 마지막 발행 시각을 계산하기 전에 같은 기준을 쓴다. */
export function validateCollectedItems(report: SourceReport, now = new Date()): SourceReport {
  const items = report.items.filter((item) => {
    if (!item || typeof item.title !== "string" || !item.title.trim() ||
        !(item.publishedAt instanceof Date) || !(item.publishedAt <= now)) return false;
    try {
      publicHttpUrl(item.link);
      return true;
    } catch {
      return false;
    }
  });
  const skipped = report.items.length - items.length;
  if (!skipped) return report;
  if (!items.length) throw new Error("no valid articles in source response");
  return {
    ...report, items,
    problems: [...report.problems, { part: "articles", reason: `${skipped} invalid or future items` }],
  };
}

export function statusOf(report: SourceReport): "ok" | "empty" | "partial" {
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
