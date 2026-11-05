import { pool } from '../db.js';
import { hashPassword } from '../lib/crypto.js';
import { migrate } from '../migrate.js';

// 用法：npm run create-admin -- <帳號> <密碼> [顯示名稱]
const [username, password, name = '管理員'] = process.argv.slice(2);
if (!username || !password || password.length < 10) {
  console.error('用法：npm run create-admin -- <帳號> <至少10字元的密碼> [顯示名稱]');
  process.exit(1);
}
await migrate(() => {});
const hash = await hashPassword(password);
await pool.query(
  `INSERT INTO users (role, username, password_hash, name) VALUES ('admin', $1, $2, $3)
   ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, name = EXCLUDED.name, disabled = false`,
  [username, hash, name],
);
console.log(`管理員 ${username} 已建立或更新`);
await pool.end();
