import { createHash } from "node:crypto";
import { sql } from "./client";

const DAILY_UPLOADS_PER_DEVICE = 5;
const DAILY_UPLOADS_TOTAL = 30;
const DAILY_BYTES_TOTAL = 20 * 1024 * 1024;

export async function reserveCommunityUpload(deviceId: string, bytes: number): Promise<boolean> {
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > DAILY_BYTES_TOTAL) return false;
  const deviceKey = createHash("sha256").update(deviceId).digest("hex");

  // One UPSERT serializes every reservation, including the first upload of a new UTC day.
  // A storage error can still represent a completed write, so never refund a reservation.
  const rows = await sql`
    INSERT INTO community_upload_budget (singleton, budget_day, upload_count, uploaded_bytes, device_counts)
    VALUES (TRUE, (statement_timestamp() AT TIME ZONE 'UTC')::date, 1, ${bytes},
            jsonb_build_object(${deviceKey}::text, 1))
    ON CONFLICT (singleton) DO UPDATE SET
      budget_day = EXCLUDED.budget_day,
      upload_count = CASE WHEN community_upload_budget.budget_day = EXCLUDED.budget_day
        THEN community_upload_budget.upload_count + 1 ELSE EXCLUDED.upload_count END,
      uploaded_bytes = CASE WHEN community_upload_budget.budget_day = EXCLUDED.budget_day
        THEN community_upload_budget.uploaded_bytes + EXCLUDED.uploaded_bytes ELSE EXCLUDED.uploaded_bytes END,
      device_counts = CASE WHEN community_upload_budget.budget_day = EXCLUDED.budget_day
        THEN jsonb_set(community_upload_budget.device_counts, ARRAY[${deviceKey}::text],
          to_jsonb(COALESCE((community_upload_budget.device_counts ->> ${deviceKey})::integer, 0) + 1))
        ELSE EXCLUDED.device_counts END
    WHERE community_upload_budget.budget_day < EXCLUDED.budget_day OR (
      community_upload_budget.budget_day = EXCLUDED.budget_day
      AND community_upload_budget.upload_count < ${DAILY_UPLOADS_TOTAL}
      AND community_upload_budget.uploaded_bytes + EXCLUDED.uploaded_bytes <= ${DAILY_BYTES_TOTAL}
      AND COALESCE((community_upload_budget.device_counts ->> ${deviceKey})::integer, 0) < ${DAILY_UPLOADS_PER_DEVICE}
    )
    RETURNING upload_count
  `;
  return rows.length === 1;
}
