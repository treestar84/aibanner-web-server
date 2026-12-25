import {
  getSourceIngestionStates,
  upsertSourceIngestionState,
  type SourceIngestionState,
} from "@/lib/db/queries";

// 보관 기간이 지난 자료를 하루 한 번 지우는 때를 정한다. 예약 실행은 자주 늦거나 빠지므로
// "몇 시인지"가 아니라 "마지막으로 성공한 지 얼마나 됐는지"로 판단한다.

const CLEANUP_STATE_KEY = "maintenance:cleanup";
/** 24시간으로 두면 어제보다 조금 일찍 실행된 날을 건너뛴다. */
const CLEANUP_INTERVAL_HOURS = 20;

export function isCleanupDue(
  states: readonly Pick<SourceIngestionState, "source_key" | "last_success_at_utc">[],
  now: Date
): boolean {
  const last = states.find((state) => state.source_key === CLEANUP_STATE_KEY)?.last_success_at_utc;
  return !last || now.getTime() - new Date(last).getTime() >= CLEANUP_INTERVAL_HOURS * 3_600_000;
}

/** 확인에 실패하면 이번에는 지우지 않는다. 다음 실행에서 다시 본다. */
export async function shouldRunCleanup(now = new Date()): Promise<boolean> {
  try {
    return isCleanupDue(await getSourceIngestionStates(), now);
  } catch (error) {
    console.error("[cleanup] could not read the last run", error);
    return false;
  }
}

/** 정리가 끝까지 성공했을 때만 부른다. 실패한 날은 적지 않아 다음 실행에서 다시 한다. */
export async function markCleanupDone(deletedRows: number, now = new Date()): Promise<void> {
  await upsertSourceIngestionState({
    source_key: CLEANUP_STATE_KEY,
    last_success_at_utc: now.toISOString(),
    last_published_at_utc: null,
    last_item_count: deletedRows,
    last_window_hours: CLEANUP_INTERVAL_HOURS,
  });
}
