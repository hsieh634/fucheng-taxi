import { existsSync } from 'node:fs';

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`缺少環境變數 ${name}`);
  return v;
}

function nonNegativeInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`環境變數 ${name} 要是 0 或正整數`);
  return n;
}

const nodeEnv = process.env.NODE_ENV ?? 'development';

export const config = {
  nodeEnv,
  isProd: nodeEnv === 'production',
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? '0.0.0.0',
  databaseUrl: env('DATABASE_URL', 'postgres://taxi:taxi@localhost:5432/taxi'),
  jwtSecret: env('JWT_SECRET', nodeEnv === 'production' ? undefined : 'dev-only-secret-change-me-dev-only'),
  /** console = 驗證碼印在伺服器紀錄（開發用）；mitake = 三竹簡訊 */
  smsProvider: (process.env.SMS_PROVIDER ?? 'console') as 'console' | 'mitake',
  mitake: {
    username: process.env.MITAKE_USERNAME ?? '',
    password: process.env.MITAKE_PASSWORD ?? '',
    apiUrl: process.env.MITAKE_API_URL ?? 'https://smsapi.mitake.com.tw/api/mtk/SmSend',
  },
  googleMapsKey: process.env.GOOGLE_MAPS_API_KEY ?? '',
  /**
   * 測試模式（只能在自己電腦或封閉測試時打開）：
   * 驗證碼顯示在登入畫面、司機可以在地圖上手動設定位置（手機在沒有 HTTPS 的網址下無法定位）
   */
  testMode: process.env.TEST_MODE === 'true',
  /** 測試期還沒接簡訊時，把驗證碼顯示在登入畫面。任何人都能用任何號碼登入，只能在封閉測試時打開 */
  showOtpOnScreen: process.env.SHOW_OTP_ON_SCREEN === 'true' || process.env.TEST_MODE === 'true',
  /** 第一次啟動時自動建立的後台帳號（已存在就不會改） */
  adminUsername: process.env.ADMIN_USERNAME ?? '',
  adminPassword: process.env.ADMIN_PASSWORD ?? '',
  // 開發時程式在 server/src，編譯後在 server/dist/src，兩種位置都找得到前端檔案
  webDist:
    process.env.WEB_DIST ??
    [new URL('../../web/dist', import.meta.url), new URL('../../../web/dist', import.meta.url)]
      .map((u) => u.pathname)
      .find((p) => existsSync(p)) ??
    '',
  sweepIntervalMs: Number(process.env.SWEEP_INTERVAL_MS ?? 1000),
  /** 司機定位紀錄保存天數，超過自動刪除。0 = 永久保存 */
  locationLogRetentionDays: nonNegativeInt('LOCATION_LOG_RETENTION_DAYS', 365),
};

if (config.isProd && config.jwtSecret.length < 32) {
  throw new Error('JWT_SECRET 至少要 32 個字元');
}
