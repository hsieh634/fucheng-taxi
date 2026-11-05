import { z } from 'zod';
import { pool, type Db } from './db.js';

export const settingsSchema = z.object({
  /** broadcast = 搶單制；nearest = 自動派最近空車 */
  dispatchMode: z.enum(['broadcast', 'nearest']),
  /** 派單搜尋半徑（公尺） */
  radiusM: z.number().int().min(500).max(30000),
  /** 一筆訂單最多找司機多久（秒），超過就算無人接單 */
  maxWaitS: z.number().int().min(20).max(900),
  /** 自動派單時，每位司機有幾秒可以回應 */
  offerTimeoutS: z.number().int().min(5).max(120),
  /** 司機定位多久沒更新就視為不在線上（秒） */
  locationFreshS: z.number().int().min(30).max(1800),
  /** 抽成（百分比） */
  commissionPercent: z.number().min(0).max(50),
  /** 點數低於這個數字就不派單 */
  minPoints: z.number().int().min(0),
  fare: z.object({
    baseFare: z.number().int().min(0),
    baseDistanceM: z.number().int().min(0),
    stepDistanceM: z.number().int().min(1),
    stepFare: z.number().int().min(0),
    /** 夜間（23:00–06:00）加成金額 */
    nightSurcharge: z.number().int().min(0),
  }),
  serviceArea: z.object({ name: z.string(), lat: z.number(), lng: z.number(), zoom: z.number() }),
  supportPhone: z.string(),
});
export type Settings = z.infer<typeof settingsSchema>;

// 費率為示範值，正式上線前請改成主管機關公告的費率
export const defaultSettings: Settings = {
  dispatchMode: 'broadcast',
  radiusM: 4000,
  maxWaitS: 90,
  offerTimeoutS: 15,
  locationFreshS: 120,
  commissionPercent: 10,
  minPoints: 0,
  fare: { baseFare: 85, baseDistanceM: 1500, stepDistanceM: 250, stepFare: 5, nightSurcharge: 20 },
  serviceArea: { name: '台南市', lat: 22.9971, lng: 120.2126, zoom: 14 },
  supportPhone: '06-000-0000',
};

let cache: { value: Settings; at: number } | null = null;

export async function getSettings(db: Db = pool): Promise<Settings> {
  if (cache && Date.now() - cache.at < 5000) return cache.value;
  const r = await db.query(`SELECT value FROM settings WHERE key = 'app'`);
  const stored = r.rows[0]?.value ?? {};
  const merged = settingsSchema.parse({
    ...defaultSettings,
    ...stored,
    fare: { ...defaultSettings.fare, ...(stored.fare ?? {}) },
    serviceArea: { ...defaultSettings.serviceArea, ...(stored.serviceArea ?? {}) },
  });
  cache = { value: merged, at: Date.now() };
  return merged;
}

export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const current = await getSettings();
  const next = settingsSchema.parse({
    ...current,
    ...patch,
    fare: { ...current.fare, ...(patch.fare ?? {}) },
    serviceArea: { ...current.serviceArea, ...(patch.serviceArea ?? {}) },
  });
  await pool.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ('app', $1, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [next],
  );
  cache = null;
  return next;
}

export function clearSettingsCache() {
  cache = null;
}
