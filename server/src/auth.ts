import jwt from 'jsonwebtoken';
import type { FastifyRequest } from 'fastify';
import { config } from './config.js';
import { pool, one, tx } from './db.js';
import { sha256, sixDigits, verifyPassword } from './lib/crypto.js';
import { badRequest, forbidden, unauthorized, AppError } from './lib/errors.js';
import { sms } from './sms.js';

export type Role = 'passenger' | 'driver' | 'admin';
export interface AuthUser { id: number; role: Role; name: string; phone: string | null }

export function signToken(u: { id: number; role: Role }): string {
  return jwt.sign({ sub: String(u.id), role: u.role }, config.jwtSecret, { expiresIn: u.role === 'admin' ? '12h' : '60d' });
}

export async function userFromToken(token: string | undefined): Promise<AuthUser | null> {
  if (!token) return null;
  try {
    const p = jwt.verify(token, config.jwtSecret) as { sub: string; role: Role };
    const u = await one<AuthUser & { disabled: boolean }>(pool, 'SELECT id, role, name, phone, disabled FROM users WHERE id = $1', [Number(p.sub)]);
    if (!u || u.disabled || u.role !== p.role) return null;
    return { id: u.id, role: u.role, name: u.name, phone: u.phone };
  } catch {
    return null;
  }
}

export async function requireUser(req: FastifyRequest, ...roles: Role[]): Promise<AuthUser> {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
  const u = await userFromToken(token);
  if (!u) throw unauthorized();
  if (roles.length && !roles.includes(u.role)) throw forbidden();
  return u;
}

/** 台灣手機號碼：09xxxxxxxx */
export function normalizePhone(raw: string): string {
  const digits = raw.replace(/[^\d+]/g, '').replace(/^\+886/, '0');
  if (!/^09\d{8}$/.test(digits)) throw badRequest('請輸入正確的手機號碼，例如 0912345678', 'invalid_phone');
  return digits;
}

export async function requestOtp(rawPhone: string): Promise<{ phone: string; devCode?: string }> {
  const phone = normalizePhone(rawPhone);
  const recent = await one<{ n: number }>(
    pool,
    `SELECT count(*)::int AS n FROM otp_codes WHERE phone = $1 AND created_at > now() - interval '10 minutes'`,
    [phone],
  );
  if ((recent?.n ?? 0) >= 5) throw new AppError(429, 'too_many', '驗證碼要求太頻繁，請 10 分鐘後再試');
  const last = await one<{ age: number }>(
    pool,
    `SELECT extract(epoch FROM now() - created_at)::int AS age FROM otp_codes WHERE phone = $1 ORDER BY created_at DESC LIMIT 1`,
    [phone],
  );
  if (last && last.age < 30) throw new AppError(429, 'too_soon', '請稍等 30 秒再重新發送');
  const code = sixDigits();
  await pool.query(`INSERT INTO otp_codes (phone, code_hash, expires_at) VALUES ($1, $2, now() + interval '5 minutes')`, [phone, sha256(`${phone}:${code}`)]);
  await sms.send(phone, `【府城派車】您的驗證碼是 ${code}，5 分鐘內有效。請勿提供給他人。`);
  // 只有「沒有接簡訊服務」且（開發環境或明確打開測試開關）時，才把驗證碼回傳給畫面
  if (config.smsProvider === 'console' && (!config.isProd || config.showOtpOnScreen)) return { phone, devCode: code };
  return { phone };
}

/** 驗證碼正確就登入；新號碼自動建立帳號 */
export async function verifyOtp(rawPhone: string, code: string, as: 'passenger' | 'driver'): Promise<{ token: string; user: AuthUser; isNew: boolean }> {
  const phone = normalizePhone(rawPhone);
  // 驗證碼錯誤次數要在交易外寫入，否則丟出錯誤時會被回滾
  const row = await one<{ id: number; code_hash: string; attempts: number }>(
    pool,
    `SELECT id, code_hash, attempts FROM otp_codes
     WHERE phone = $1 AND used = false AND expires_at > now()
     ORDER BY created_at DESC LIMIT 1`,
    [phone],
  );
  if (!row) throw badRequest('驗證碼已過期，請重新發送', 'otp_expired');
  if (row.attempts >= 5) throw badRequest('錯誤次數太多，請重新發送驗證碼', 'otp_locked');
  if (row.code_hash !== sha256(`${phone}:${code.trim()}`)) {
    await pool.query('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1', [row.id]);
    throw badRequest('驗證碼不正確', 'otp_wrong');
  }

  return tx(async (c) => {
    const used = await c.query('UPDATE otp_codes SET used = true WHERE id = $1 AND used = false', [row.id]);
    if (used.rowCount !== 1) throw badRequest('驗證碼已使用過，請重新發送', 'otp_expired');

    let user = await one<AuthUser & { disabled: boolean }>(c, 'SELECT id, role, name, phone, disabled FROM users WHERE phone = $1', [phone]);
    let isNew = false;
    if (!user) {
      user = await one(c, `INSERT INTO users (role, phone) VALUES ($1, $2) RETURNING id, role, name, phone, disabled`, [as, phone]);
      isNew = true;
    }
    if (!user) throw new Error('建立帳號失敗');
    if (user.disabled) throw forbidden('此帳號已停用，請聯絡客服');
    if (user.role === 'admin') throw forbidden('管理員請用帳號密碼登入');
    if (as === 'driver' && user.role === 'passenger') {
      // 乘客帳號申請成為司機：沿用同一個手機號碼
      await c.query(`UPDATE users SET role = 'driver' WHERE id = $1`, [user.id]);
      user.role = 'driver';
    }
    if (as === 'passenger' && user.role === 'driver') {
      throw forbidden('這個號碼已註冊為司機，請改用司機 App 登入');
    }
    const u: AuthUser = { id: user.id, role: user.role, name: user.name, phone: user.phone };
    return { token: signToken(u), user: u, isNew };
  });
}

export async function adminLogin(username: string, password: string): Promise<{ token: string; user: AuthUser }> {
  const u = await one<AuthUser & { password_hash: string; disabled: boolean }>(
    pool,
    `SELECT id, role, name, phone, password_hash, disabled FROM users WHERE username = $1 AND role = 'admin'`,
    [username.trim()],
  );
  if (!u || u.disabled || !(await verifyPassword(password, u.password_hash))) throw unauthorized('帳號或密碼錯誤');
  const user: AuthUser = { id: u.id, role: u.role, name: u.name, phone: u.phone };
  return { token: signToken(user), user };
}
