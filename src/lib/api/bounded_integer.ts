/** LIMIT·기간 파라미터는 문자열 전체가 정수일 때만 받아들인다. */
export function boundedInteger(
  value: string | null | undefined, fallback: number, min: number, max: number,
): number {
  const raw = value?.trim();
  if (!raw || !/^-?\d+$/.test(raw)) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/** 웹·앱 API·오프라인 묶음·정리 작업에서 같은 기간을 사용한다. */
export function keywordViewLifecycleDays(): number {
  return boundedInteger(process.env.RETENTION_KEYWORD_VIEW_DAYS, 3, 1, 30);
}
