import { config } from './config.js';
import { pool } from './db.js';

/**
 * 刪除超過保存天數的司機定位紀錄，回傳刪除筆數。
 * days 為 0 表示永久保存、不刪除。分批刪除，避免一次鎖住資料表太久影響派單。
 */
export async function purgeOldLocationLogs(days = config.locationLogRetentionDays, batchSize = 5000): Promise<number> {
  if (!Number.isInteger(days) || days <= 0) return 0;
  let total = 0;
  for (;;) {
    const r = await pool.query(
      `DELETE FROM location_logs WHERE id IN (
         SELECT id FROM location_logs WHERE recorded_at < now() - make_interval(days => $1::int) LIMIT $2
       )`,
      [days, batchSize],
    );
    const n = r.rowCount ?? 0;
    total += n;
    if (n < batchSize) return total;
  }
}

let timer: NodeJS.Timeout | null = null;
let first: NodeJS.Timeout | null = null;

async function runCleanup() {
  try {
    const n = await purgeOldLocationLogs();
    if (n > 0) console.log(`已清除 ${n} 筆超過 ${config.locationLogRetentionDays} 天的定位紀錄`);
  } catch (e) {
    console.error('清除舊定位紀錄失敗', e);
  }
}

/** 啟動後 1 分鐘先清一次，之後每 6 小時清一次 */
export function startCleanup() {
  if (timer || config.locationLogRetentionDays <= 0) return;
  first = setTimeout(runCleanup, 60_000);
  first.unref();
  timer = setInterval(runCleanup, 6 * 60 * 60 * 1000);
  timer.unref();
}

export function stopCleanup() {
  if (first) clearTimeout(first);
  if (timer) clearInterval(timer);
  first = timer = null;
}
