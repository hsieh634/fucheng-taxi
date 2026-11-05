import { buildApp } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';
import { startDispatcher, stopDispatcher } from './dispatch.js';
import { migrate } from './migrate.js';
import { attachRealtime } from './realtime.js';

await migrate();
const app = await buildApp({ logger: config.isProd });
const io = attachRealtime(app.server);
await app.listen({ port: config.port, host: config.host });
startDispatcher(config.sweepIntervalMs);
console.log(`府城派車伺服器已啟動：http://localhost:${config.port}`);
if (config.smsProvider === 'console') console.log('簡訊目前是開發模式：驗證碼會印在這個視窗，不會真的寄出');

async function shutdown() {
  console.log('關閉中…');
  stopDispatcher();
  io.close();
  await app.close();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
