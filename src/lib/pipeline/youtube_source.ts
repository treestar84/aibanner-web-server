import { setTimeout as wait } from "node:timers/promises";
import Parser from "rss-parser";
import { readLimitedBody } from "../safe-fetch";
import { toSafeYouTubeMetadataUrl } from "../youtube-video-type";
import type { RssItem } from "./rss";
import { collectParts, type SourceReport, type SourceSample } from "./source_report";

// ─── YouTube Channel List ────────────────────────────────────────────────────

interface YouTubeChannel {
  channelId: string;
  name: string;
}

export const YOUTUBE_CHANNELS: readonly YouTubeChannel[] = [
  // ── AI 기업 공식 채널 ──────────────────────────────────────────────────────
  { channelId: "UCXZCJLdBC09xxGZ6gcdrc6A", name: "OpenAI" },
  { channelId: "UCrDwWp7EBBv4NwvScIpBDOA", name: "Anthropic" },
  { channelId: "UCP7jMXSY2xbc3KCAE0MHQ-A", name: "Google DeepMind" },
  { channelId: "UC7c3Kb6jYCRj4JOHHZTxKsQ", name: "GitHub" },
  // ── AI 뉴스/분석 영어 ─────────────────────────────────────────────────────
  { channelId: "UChpleBmo18P08aKCIgti38g", name: "Matt Wolfe" },
  { channelId: "UCqcbQf6yw5KzRoDDcZ_wBSw", name: "Wes Roth" },
  { channelId: "UCMwVTLZIRRUyyVrkjDpn4pA", name: "Cole Medin" },
  { channelId: "UCNJ1Ymd5yFuUPtn21xtRbbw", name: "AI Explained" },
  { channelId: "UC_x36zCEGilGpB1m-V4gmjg", name: "IndyDevDan" },
  { channelId: "UCXZFVVCFahewxr3est7aT7Q", name: "McKay Wrigley" },
  { channelId: "UCsBjURrPoezykLs9EqgamOA", name: "Fireship" },
  { channelId: "UCHhYXsLBEVVnbvsq57n1MTQ", name: "The AI Advantage" },
  { channelId: "UCjqXiO67iUfqD5RppPXIqqg", name: "The World of AI" },
  { channelId: "UCOXRjenlq9PmlTqd_JhAbMQ", name: "Eric Tech" },
  { channelId: "UCw_B1AMdUph-BVZ2ZC6do7A", name: "EvanDoesTech" },
  // ── 한국어 AI 개발 ────────────────────────────────────────────────────────
  { channelId: "UCt2wAAXgm87ACiQnDHQEW6Q", name: "테디노트 TeddyNote" },
  { channelId: "UCQNE2JmbasNYbjGAcuBiRRg", name: "조코딩 JoCoding" },
  { channelId: "UCxj3eVTAv9KLdrowXcuCFDQ", name: "빌더 조쉬 Builder Josh" },
  { channelId: "UCxZ2AlaT0hOmxzZVbF_j_Sw", name: "코드팩토리" },
  // TODO(OQ-3, audit-A#L728-742): 한국 바이브코더 추천 4채널 추가 예정.
  //   - 안될공학
  //   - 노마드코더 (Nomad Coders)
  //   - 드림코딩 by 엘리
  //   - 메타코드M
  // channelId 확정 후 위 배열에 4행 추가하면 됨 (yt-dlp 또는 YouTube Data API 사용).
];

// ─── Parser ──────────────────────────────────────────────────────────────────

type ChannelFields = { "yt:channelId"?: string };
type VideoFields = ChannelFields & { "yt:videoId"?: string; published?: string };
const parser = new Parser<ChannelFields, VideoFields>({
  customFields: {
    feed: ["yt:channelId"],
    item: ["yt:channelId", "yt:videoId", "published"],
  },
});

// 같은 시각에 503을 받은 네 작업이 다시 한꺼번에 요청하지 않도록 분산한다.
// 요청 횟수는 그대로 유지하고 서버가 지정한 대기 시간보다 일찍 보내지 않는다.
export function youtubeRetryDelay(channelId: string, retryAfter: string | null, now = Date.now()) {
  const raw = retryAfter?.trim();
  const requested = !raw ? 0 : /^\d+$/.test(raw) ? Number(raw) * 1000 :
    /GMT$/i.test(raw) ? Date.parse(raw) - now : NaN;
  if (!Number.isFinite(requested) || requested > 1500) return null;
  const index = Math.max(0, YOUTUBE_CHANNELS.findIndex((c) => c.channelId === channelId));
  return Math.min(1500, Math.max(350, requested) + (index % 4) * 175);
}

// 회차 안에서만 공유한다. 네 자리가 재시도에 모두 점유되면 느린 응답 때문에
// 뒤쪽 정상 채널이 15초 안에 첫 요청조차 못 할 수 있다. 재시도는 항상 줄 끝에 둔다.
class FeedQueue {
  private free = 4;
  private readonly waiting: (() => void)[] = [];
  private nextRetry = 0;

  async acquire() {
    if (this.free > 0) this.free--;
    else await new Promise<void>(resolve => this.waiting.push(resolve));
  }

  release() {
    const next = this.waiting.shift();
    if (next) next();
    else this.free++;
  }

  // 앞 요청을 기다리는 사이에 원래의 재시도 대기가 겹쳐도 한꺼번에 재전송하지 않는다.
  async paceRetry(signal: AbortSignal) {
    const now = performance.now();
    const start = Math.max(now, this.nextRetry);
    this.nextRetry = start + 200;
    if (start > now) await wait(Math.ceil(start - now), undefined, { signal });
  }
}

async function fetchFeed(channelId: string, deadline: AbortSignal, sample: SourceSample, queue: FeedQueue): Promise<string> {
  const url = new URL("https://www.youtube.com/feeds/videos.xml");
  url.searchParams.set("channel_id", channelId);
  let signal = deadline;
  for (let attempt = 0; ; attempt++) {
    await queue.acquire();
    try {
      signal.throwIfAborted();
      if (attempt === 0) signal = AbortSignal.any([deadline, AbortSignal.timeout(8000)]);
      else {
        await queue.paceRetry(signal);
        signal.throwIfAborted();
      }
      sample.attempts = attempt + 1;
      sample.http = undefined;
      const response = await fetch(url, {
        headers: { "User-Agent": "VibeNow/1.0", Accept: "application/atom+xml, application/xml" },
        redirect: "error", cache: "no-store", signal,
      });
      sample.http = response.status;
      if (attempt === 0) sample.firstHttp = response.status;
      if (response.ok) return (await readLimitedBody(response, 1024 * 1024)).toString("utf8");
      await response.body?.cancel();
      if (attempt === 0 && response.status === 503) {
        const ms = youtubeRetryDelay(channelId, response.headers.get("retry-after"));
        if (ms !== null) {
          sample.retryDelayMs = ms; // 기존 지표는 채널별 기본 대기량이며 대기열 시간은 제외한다.
          // 기존 503 대기 중에는 자리를 유지해 첫 요청도 한꺼번에 몰리지 않게 한다.
          await wait(ms, undefined, { signal });
          continue;
        }
        sample.retryDeferred = true;
      }
      throw new Error(`YouTube feed HTTP ${response.status}`);
    } finally {
      queue.release();
    }
  }
}

async function fetchChannel(
  channel: YouTubeChannel, cutoff: number, now: number, deadline: AbortSignal, sample: SourceSample, queue: FeedQueue,
): Promise<RssItem[]> {
  const xml = await fetchFeed(channel.channelId, deadline, sample, queue);
  if (!xml.trim()) {
    sample.emptyDocument = true;
    throw new Error("Empty YouTube feed document");
  }
  const feed = await parser.parseString(xml);
  sample.raw = feed.items.length;
  const id = feed["yt:channelId"];
  // Atom 헤더는 UC 접두사를 생략할 수 있다. 영상별 ID는 접두사를 포함한다.
  if (id !== channel.channelId && id !== channel.channelId.slice(2)) {
    throw new Error("YouTube channel ID mismatch");
  }
  const name = (typeof feed.title === "string" && feed.title.trim()) || channel.name;
  const items: RssItem[] = [];
  let valid = 0;
  sample.dated = 0;
  for (const item of feed.items) {
    const videoId = item["yt:videoId"];
    const link = toSafeYouTubeMetadataUrl(item.link ?? "");
    const title = typeof item.title === "string" ? item.title.trim() : "";
    // 수정 시각만 있는 오래된 영상이 새 소식으로 올라가지 않게 한다.
    const published = Date.parse(item.published ?? "");
    if (published > cutoff && published <= now) sample.dated++;
    if (item["yt:channelId"] !== channel.channelId || !videoId || !/^[\w-]{11}$/.test(videoId) ||
        !link || !link.endsWith(videoId) || !title || !Number.isFinite(published) || published > now) continue;
    valid++;
    if (published <= cutoff) continue;
    items.push({
      title, link, publishedAt: new Date(published),
      summary: (item.contentSnippet ?? item.content ?? "").slice(0, 500),
      sourceDomain: "youtube.com",
      feedTitle: `YouTube: ${name}`,
      tier: "COMMUNITY",
      lang: /[가-힣]/.test(channel.name) ? "ko" : "en",
    });
  }
  if (feed.items.length && !valid) throw new Error("No valid YouTube videos");
  return items;
}

export async function collectYoutubeItems(
  windowHours = 72,
  channelHours: (channelId: string) => number = () => windowHours,
): Promise<SourceReport> {
  const now = Date.now();
  const deadline = AbortSignal.timeout(15_000);
  const queue = new FeedQueue();
  return collectParts(
    YOUTUBE_CHANNELS.map((channel) => ({
      name: channel.name, healthKey: channel.channelId,
      collect: (sample) => {
        sample.attempts = 0;
        const cutoff = now - channelHours(channel.channelId) * 3_600_000;
        return fetchChannel(channel, cutoff, now, deadline, sample, queue).catch((error: unknown) => {
          if (deadline.aborted || (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name))) {
            sample.timedOut = true;
            if (sample.firstHttp === 503 && sample.attempts === 1) sample.retryDeferred = true;
          }
          throw error;
        });
      },
    })),
    // 모든 첫 요청을 즉시 대기열에 등록한다. 실제 동시 요청 수는 FeedQueue에서 제한한다.
    { measure: true },
  );
}
