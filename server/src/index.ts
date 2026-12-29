import { buildApp } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';
import { hashPassword } from './lib/crypto.js';
import { startCleanup, stopCleanup } from './cleanup.js';
import { startDispatcher, stopDispatcher } from './dispatch.js';
import { migrate } from './migrate.js';
import { attachRealtime } from './realtime.js';

await migrate();
await ensureAdmin();
const app = await buildApp({ logger: config.isProd });
const io = attachRealtime(app.server);
await app.listen({ port: config.port, host: config.host });
startDispatcher(config.sweepIntervalMs);
startCleanup();
console.log(`府城派車伺服器已啟動：http://localhost:${config.port}`);
console.log(
  config.locationLogRetentionDays > 0
    ? `司機定位紀錄保存 ${config.locationLogRetentionDays} 天，超過自動刪除`
    : '司機定位紀錄永久保存（LOCATION_LOG_RETENTION_DAYS=0）',
);
if (config.smsProvider === 'console') console.log('簡訊目前是開發模式：驗證碼會印在這個視窗，不會真的寄出');
if (config.testMode) console.log('⚠ 測試模式已開啟：驗證碼會顯示在登入畫面，司機可手動設定位置。正式營運前請關閉');

/** 設定檔有填 ADMIN_USERNAME / ADMIN_PASSWORD 時，第一次啟動自動建立後台帳號 */
async function ensureAdmin() {
  if (!config.adminUsername || !config.adminPassword) return;
  if (config.adminPassword.length < 10) {
    console.log('ADMIN_PASSWORD 至少要 10 個字元，沒有建立後台帳號');
    return;
  }
  const exists = await pool.query('SELECT 1 FROM users WHERE username = $1', [config.adminUsername]);
  if (exists.rowCount) return;
  await pool.query(`INSERT INTO users (role, username, password_hash, name) VALUES ('admin', $1, $2, '管理員')`, [
    config.adminUsername,
    await hashPassword(config.adminPassword),
  ]);
  console.log(`已建立後台帳號 ${config.adminUsername}`);
}

async function shutdown() {
  console.log('關閉中…');
  stopDispatcher();
  stopCleanup();
  io.close();
  await app.close();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
