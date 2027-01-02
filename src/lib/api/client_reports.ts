// 클라이언트 텔레메트리(에러 리포트/애널리틱스 이벤트) 페이로드 검증·정규화.
// 공개 엔드포인트로 들어오는 임의 입력이므로 모든 필드를 화이트리스트 방식으로
// 잘라내고, 초과분은 조용히 버린다 (악성/비정상 클라이언트가 4xx 재시도 루프를
// 돌지 않도록 관대하게 수용하되 저장량은 서버가 통제).

export const MAX_ERRORS_PER_BATCH = 20;
export const MAX_EVENTS_PER_BATCH = 50;
export const MAX_MESSAGE_LENGTH = 500;
export const MAX_STACK_LENGTH = 8000;
export const MAX_ERROR_COUNT = 1000;
export const MAX_EVENT_COUNT = 10_000;

const CLIENT_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
const EVENT_NAME_PATTERN = /^[a-z0-9_]{1,64}$/;
const FINGERPRINT_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

// UTF-16을 중간에서 자른 문자열도 PostgreSQL의 JSONB·UTF-8 입력으로 안전하게 변환한다.
function boundedText(value: string, maxLength: number): string {
  return value.slice(0, maxLength).replace(/[\uD800-\uDFFF]/gu, "\uFFFD");
}

function cleanShortText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return boundedText(value.replace(/[\u0000-\u001f\u007f]/g, " ").trim(), maxLength);
}

export interface ClientMeta {
  clientId: string;
  appVersion: string;
  platform: string;
  osVersion: string;
  deviceModel: string;
}

export function parseClientMeta(body: unknown): ClientMeta | null {
  if (typeof body !== "object" || body === null) return null;
  const record = body as Record<string, unknown>;
  const clientId = typeof record.clientId === "string" ? record.clientId.trim() : "";
  if (!CLIENT_ID_PATTERN.test(clientId)) return null;
  return {
    clientId,
    appVersion: cleanShortText(record.appVersion, 32),
    platform: cleanShortText(record.platform, 16).toLowerCase(),
    osVersion: cleanShortText(record.osVersion, 32),
    deviceModel: cleanShortText(record.deviceModel, 64),
  };
}

export interface ClientErrorItem {
  fingerprint: string;
  message: string;
  stack: string;
  isFatal: boolean;
  count: number;
}

export function parseErrorItems(value: unknown): ClientErrorItem[] {
  if (!Array.isArray(value)) return [];
  const items: ClientErrorItem[] = [];
  for (const raw of value.slice(0, MAX_ERRORS_PER_BATCH)) {
    if (typeof raw !== "object" || raw === null) continue;
    const record = raw as Record<string, unknown>;
    const fingerprint =
      typeof record.fingerprint === "string" ? record.fingerprint.trim() : "";
    if (!FINGERPRINT_PATTERN.test(fingerprint)) continue;
    const message = cleanShortText(record.message, MAX_MESSAGE_LENGTH);
    if (message.length === 0) continue;
    const count =
      typeof record.count === "number" && Number.isFinite(record.count)
        ? Math.min(MAX_ERROR_COUNT, Math.max(1, Math.floor(record.count)))
        : 1;
    items.push({
      fingerprint,
      message,
      stack:
        typeof record.stack === "string"
          ? boundedText(record.stack, MAX_STACK_LENGTH).replaceAll("\0", " ")
          : "",
      isFatal: record.isFatal === true,
      count,
    });
  }
  return items;
}

// 구버전의 요청도 저장 경계에서 축소한다. 서버가 사용자 입력, URL,
// 헤더, 기기 경로를 예외 메시지나 스택 표본으로 남기지 않도록 한다.
export function diagnosticSample(item: ClientErrorItem): ClientErrorItem {
  const kind = item.message.split(":", 1)[0];
  const message = /^(?:[a-zA-Z_][a-zA-Z0-9_]{0,69}(?:Error|Exception)|Error|Exception|String|Unknown)$/.test(kind)
    ? kind : "Unknown";
  const stack = item.stack.split(/\r?\n/, 60).flatMap((line) => {
    const match = /(?:^|\()(package:(?:ai_trend_news|flutter|dio)\/[a-zA-Z0-9_/-]{1,190}\.dart:\d{1,7}(?::\d{1,7})?)(?:\)$|$)/.exec(line.trim());
    return match ? [match[1]] : [];
  }).slice(0, 12).join("\n");
  return { ...item, message, stack };
}

export interface AnalyticsEventItem {
  name: string;
  count: number;
}

export function parseEventItems(value: unknown): AnalyticsEventItem[] {
  if (!Array.isArray(value)) return [];
  const merged = new Map<string, number>();
  for (const raw of value.slice(0, MAX_EVENTS_PER_BATCH)) {
    if (typeof raw !== "object" || raw === null) continue;
    const record = raw as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name.trim() : "";
    if (!EVENT_NAME_PATTERN.test(name)) continue;
    const count =
      typeof record.count === "number" && Number.isFinite(record.count)
        ? Math.min(MAX_EVENT_COUNT, Math.max(1, Math.floor(record.count)))
        : 1;
    merged.set(name, Math.min(MAX_EVENT_COUNT, (merged.get(name) ?? 0) + count));
  }
  return [...merged.entries()].map(([name, count]) => ({ name, count }));
}
