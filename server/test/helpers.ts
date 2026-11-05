import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { resetLocationThrottle } from '../src/drivers.js';
import { hub } from '../src/hub.js';
import { hashPassword } from '../src/lib/crypto.js';
import { migrate } from '../src/migrate.js';
import { clearSettingsCache } from '../src/settings.js';
import { consoleSms } from '../src/sms.js';

export const events: Array<{ to: number | 'admins'; event: string; payload: any }> = [];
hub.use({
  toUser: (id, event, payload) => events.push({ to: id, event, payload }),
  toAdmins: (event, payload) => events.push({ to: 'admins', event, payload }),
});

export async function resetDb() {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(() => {});
  clearSettingsCache();
  resetLocationThrottle();
  events.length = 0;
}

let app: FastifyInstance | null = null;
export async function getApp() {
  if (!app) {
    app = await buildApp();
    await app.ready();
  }
  return app;
}

export async function api(method: string, url: string, token?: string, body?: unknown) {
  const a = await getApp();
  const res = await a.inject({
    method: method as any,
    url,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    payload: body as any,
  });
  const json = res.headers['content-type']?.toString().includes('json') ? res.json() : res.body;
  return { status: res.statusCode, body: json as any };
}

let phoneSeq = 10000000;
export function nextPhone() {
  phoneSeq += 1;
  return `09${String(phoneSeq).slice(-8)}`;
}

export async function login(as: 'passenger' | 'driver', phone = nextPhone(), name = as === 'driver' ? '測試司機' : '測試乘客') {
  const r1 = await api('POST', '/api/auth/otp', undefined, { phone });
  if (r1.status !== 200) throw new Error(JSON.stringify(r1.body));
  const code = /(\d{6})/.exec(consoleSms.last.get(phone) ?? '')![1];
  const r2 = await api('POST', '/api/auth/verify', undefined, { phone, code, as });
  if (r2.status !== 200) throw new Error(JSON.stringify(r2.body));
  const token = r2.body.token as string;
  if (as === 'passenger') await api('PATCH', '/api/me', token, { name });
  return { token, id: r2.body.user.id as number, phone };
}

let plateSeq = 1000;
/** 建立一位已審核、已上線、在指定位置的司機 */
export async function onlineDriver(lat: number, lng: number, points = 500) {
  const d = await login('driver');
  plateSeq += 1;
  const r = await api('PUT', '/api/driver/profile', d.token, {
    name: `司機${plateSeq}`,
    plate: `TDA-${plateSeq}`,
    carModel: 'Toyota Altis',
    carColor: '黃色',
    licenseNo: `L${plateSeq}`,
    permitNo: `P${plateSeq}`,
  });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  await pool.query(`UPDATE drivers SET status = 'approved', points = $2 WHERE user_id = $1`, [d.id, points]);
  await api('POST', '/api/driver/location', d.token, { lat, lng });
  const on = await api('POST', '/api/driver/online', d.token, { online: true });
  if (on.status !== 200) throw new Error(JSON.stringify(on.body));
  return d;
}

export async function admin() {
  const hash = await hashPassword('admin-password-123');
  await pool.query(`INSERT INTO users (role, username, password_hash, name) VALUES ('admin', 'boss', $1, '老闆') ON CONFLICT (username) DO NOTHING`, [hash]);
  const r = await api('POST', '/api/auth/admin', undefined, { username: 'boss', password: 'admin-password-123' });
  return { token: r.body.token as string, id: r.body.user.id as number };
}

export async function setSettings(patch: Record<string, unknown>) {
  const a = await admin();
  const r = await api('PUT', '/api/admin/settings', a.token, patch);
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
}

// 台南火車站附近
export const STATION = { lat: 22.99714, lng: 120.21262, address: '台南火車站' };
export const SKM = { lat: 23.00793, lng: 120.20187, address: '新光三越 台南小北門店' };

export function offersFor(driverId: number) {
  return events.filter((e) => e.to === driverId && e.event === 'offer:new').map((e) => e.payload);
}
