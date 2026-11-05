import { pool, tx, one, many } from './db.js';
import { step, sweep } from './dispatch.js';
import { hub, Outbox } from './hub.js';
import { badRequest, conflict, notFound } from './lib/errors.js';
import { loadOrderView, offerView, type OrderRow } from './views.js';

export interface DriverProfileInput {
  name: string;
  plate: string;
  carModel: string;
  carColor: string;
  licenseNo: string;
  permitNo: string;
  permitExpiresOn?: string | null;
  insuranceExpiresOn?: string | null;
}

export function normalizePlate(p: string): string {
  const v = p.trim().toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z0-9]{2,4}-[A-Z0-9]{2,4}$/.test(v)) throw badRequest('車牌格式不正確，例如 TDA-2561', 'invalid_plate');
  return v;
}

/** 司機送出或修改資料；修改證件或車牌後需要重新審核 */
export async function saveDriverProfile(userId: number, input: DriverProfileInput) {
  const plate = normalizePlate(input.plate);
  if (!input.name.trim()) throw badRequest('請填寫姓名');
  if (!input.licenseNo.trim() || !input.permitNo.trim()) throw badRequest('請填寫職業駕照和執業登記證號碼');
  return tx(async (c) => {
    const taken = await one(c, `SELECT 1 FROM drivers WHERE plate = $1 AND user_id <> $2`, [plate, userId]);
    if (taken) throw conflict('這個車牌已經被其他司機登記', 'plate_taken');
    await c.query(`UPDATE users SET name = $2 WHERE id = $1`, [userId, input.name.trim()]);
    const existing = await one(c, `SELECT plate, license_no, permit_no, status FROM drivers WHERE user_id = $1`, [userId]);
    if (!existing) {
      await c.query(
        `INSERT INTO drivers (user_id, plate, car_model, car_color, license_no, permit_no, permit_expires_on, insurance_expires_on)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [userId, plate, input.carModel, input.carColor, input.licenseNo.trim(), input.permitNo.trim(), input.permitExpiresOn || null, input.insuranceExpiresOn || null],
      );
    } else {
      const needsReview = existing.plate !== plate || existing.license_no !== input.licenseNo.trim() || existing.permit_no !== input.permitNo.trim();
      await c.query(
        `UPDATE drivers SET plate = $2, car_model = $3, car_color = $4, license_no = $5, permit_no = $6,
                permit_expires_on = $7, insurance_expires_on = $8,
                status = CASE WHEN $9 AND status = 'approved' THEN 'pending' ELSE status END,
                online = CASE WHEN $9 THEN false ELSE online END
          WHERE user_id = $1`,
        [userId, plate, input.carModel, input.carColor, input.licenseNo.trim(), input.permitNo.trim(), input.permitExpiresOn || null, input.insuranceExpiresOn || null, needsReview],
      );
    }
    return driverSelf(userId, c);
  });
}

export async function driverSelf(userId: number, db: import('./db.js').Db = pool) {
  const d = await one(
    db,
    `SELECT u.id, u.name, u.phone, d.* FROM users u LEFT JOIN drivers d ON d.user_id = u.id WHERE u.id = $1`,
    [userId],
  );
  if (!d) throw notFound();
  if (!d.plate) return { id: d.id, name: d.name, phone: d.phone, registered: false as const };
  return {
    id: d.id,
    name: d.name,
    phone: d.phone,
    registered: true as const,
    plate: d.plate,
    carModel: d.car_model,
    carColor: d.car_color,
    licenseNo: d.license_no,
    permitNo: d.permit_no,
    permitExpiresOn: d.permit_expires_on,
    insuranceExpiresOn: d.insurance_expires_on,
    status: d.status as 'pending' | 'approved' | 'suspended',
    reviewNote: d.review_note,
    points: d.points,
    rating: d.rating_count ? Math.round((d.rating_sum / d.rating_count) * 10) / 10 : null,
    online: d.online,
    currentOrderId: d.current_order_id,
  };
}

/** 司機 App 開啟時要的全部狀態：個人資料、進行中訂單、待回覆派單、今日統計 */
export async function driverState(userId: number) {
  const me = await driverSelf(userId);
  if (!me.registered) return { me, currentOrder: null, offers: [], today: { count: 0, fare: 0 } };
  const currentOrder = me.currentOrderId ? await loadOrderView(pool, me.currentOrderId) : null;
  const offerRows = await many<OrderRow & { distance_m: number; expires_at: Date }>(
    pool,
    `SELECT o.*, f.distance_m, f.expires_at AS offer_expires_at
       FROM order_offers f JOIN orders o ON o.id = f.order_id
      WHERE f.driver_id = $1 AND f.response IS NULL AND f.expires_at > now() AND o.status = 'dispatching'
      ORDER BY f.created_at`,
    [userId],
  );
  const today = await one<{ count: number; fare: number }>(
    pool,
    `SELECT count(*)::int AS count, coalesce(sum(final_fare), 0)::int AS fare FROM orders
      WHERE driver_id = $1 AND status = 'completed' AND completed_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei'`,
    [userId],
  );
  return {
    me,
    currentOrder,
    offers: offerRows.map((r: any) => offerView(r, r.distance_m, r.offer_expires_at)),
    today: today ?? { count: 0, fare: 0 },
  };
}

export async function setOnline(userId: number, online: boolean) {
  const out = new Outbox();
  const affected: number[] = [];
  await tx(async (c) => {
    const d = await one(c, `SELECT status, current_order_id FROM drivers WHERE user_id = $1 FOR UPDATE`, [userId]);
    if (!d) throw badRequest('請先填寫司機資料');
    if (online && d.status !== 'approved') throw conflict(d.status === 'pending' ? '資料審核中，通過後才能上線' : '帳號已停權，請聯絡客服', 'not_approved');
    if (!online && d.current_order_id) throw conflict('還有進行中的訂單，完成後才能下線', 'has_order');
    await c.query(`UPDATE drivers SET online = $2 WHERE user_id = $1`, [userId, online]);
    if (!online) {
      const rows = await many<{ order_id: number }>(
        c,
        `UPDATE order_offers SET response = 'closed', responded_at = now() WHERE driver_id = $1 AND response IS NULL RETURNING order_id`,
        [userId],
      );
      for (const r of rows) {
        out.user(userId, 'offer:closed', { orderId: r.order_id, reason: 'offline' });
        affected.push(r.order_id);
      }
    }
  });
  out.flush();
  hub.toAdmins('admin:driver', await driverMapRow(userId));
  for (const id of affected) await step(id);
  if (online) await sweep();
  return driverSelf(userId);
}

const lastLog = new Map<number, number>();
const lastAdminPush = new Map<number, number>();

/** 測試用：清除定位節流狀態 */
export function resetLocationThrottle() {
  lastLog.clear();
  lastAdminPush.clear();
}

/** 司機回傳定位：更新位置、寫定位紀錄、轉給乘客與後台 */
export async function updateLocation(userId: number, lat: number, lng: number, heading: number | null) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw badRequest('定位資料不正確');
  const d = await one<{ current_order_id: number | null; online: boolean }>(
    pool,
    `UPDATE drivers SET lat = $2, lng = $3, heading = $4, location_at = now() WHERE user_id = $1 RETURNING current_order_id, online`,
    [userId, lat, lng, heading],
  );
  if (!d) throw badRequest('請先填寫司機資料');
  const now = Date.now();
  const orderId = d.current_order_id;
  let passengerId: number | null = null;
  let occupied = false;
  if (orderId) {
    const o = await one<{ passenger_id: number | null; status: string }>(pool, `SELECT passenger_id, status FROM orders WHERE id = $1`, [orderId]);
    passengerId = o?.passenger_id ?? null;
    occupied = o?.status === 'on_trip';
  }
  const interval = orderId ? 5000 : 15000;
  if (now - (lastLog.get(userId) ?? 0) >= interval) {
    lastLog.set(userId, now);
    await pool.query(
      `INSERT INTO location_logs (driver_id, order_id, occupied, lat, lng) VALUES ($1, $2, $3, $4, $5)`,
      [userId, orderId, occupied, lat, lng],
    );
  }
  if (passengerId) hub.toUser(passengerId, 'driver:location', { orderId, lat, lng, heading });
  if (now - (lastAdminPush.get(userId) ?? 0) >= 3000) {
    lastAdminPush.set(userId, now);
    hub.toAdmins('admin:driver', await driverMapRow(userId));
  }
  // 進入服務範圍的空車由每秒執行的派單計時器自動納入
}

export async function driverMapRow(userId: number) {
  return one(
    pool,
    `SELECT u.id, u.name, u.phone, d.plate, d.status, d.online, d.current_order_id AS "currentOrderId", d.points, d.lat, d.lng, d.location_at AS "locationAt",
            o.status AS "orderStatus"
       FROM users u JOIN drivers d ON d.user_id = u.id LEFT JOIN orders o ON o.id = d.current_order_id
      WHERE u.id = $1`,
    [userId],
  );
}

/** 後台調整點數（儲值、補償、扣除） */
export async function adjustPoints(adminId: number, driverId: number, delta: number, reason: 'topup' | 'adjust' | 'refund', note: string) {
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 1_000_000) throw badRequest('點數要是非零整數');
  const out = new Outbox();
  const balance = await tx(async (c) => {
    const d = await one<{ points: number }>(c, `UPDATE drivers SET points = points + $2 WHERE user_id = $1 RETURNING points`, [driverId, delta]);
    if (!d) throw notFound('找不到司機');
    await c.query(
      `INSERT INTO point_ledger (driver_id, delta, balance_after, reason, admin_id, note) VALUES ($1, $2, $3, $4, $5, $6)`,
      [driverId, delta, d.points, reason, adminId, note],
    );
    await c.query(`INSERT INTO admin_audit (admin_id, action, target, data) VALUES ($1, 'points', $2, $3)`, [
      adminId,
      `driver:${driverId}`,
      { delta, reason, note },
    ]);
    out.user(driverId, 'driver:points', { points: d.points });
    return d.points;
  });
  out.flush();
  return { points: balance };
}

export async function setDriverStatus(adminId: number, driverId: number, status: 'approved' | 'suspended' | 'pending', note: string) {
  const out = new Outbox();
  await tx(async (c) => {
    const d = await one(c, `SELECT current_order_id FROM drivers WHERE user_id = $1 FOR UPDATE`, [driverId]);
    if (!d) throw notFound('找不到司機');
    await c.query(
      `UPDATE drivers SET status = $2, review_note = $3, online = CASE WHEN $2 = 'approved' THEN online ELSE false END WHERE user_id = $1`,
      [driverId, status, note],
    );
    if (status !== 'approved') {
      const rows = await many<{ order_id: number }>(
        c,
        `UPDATE order_offers SET response = 'closed', responded_at = now() WHERE driver_id = $1 AND response IS NULL RETURNING order_id`,
        [driverId],
      );
      for (const r of rows) out.user(driverId, 'offer:closed', { orderId: r.order_id, reason: 'suspended' });
    }
    await c.query(`INSERT INTO admin_audit (admin_id, action, target, data) VALUES ($1, 'driver_status', $2, $3)`, [
      adminId,
      `driver:${driverId}`,
      { status, note },
    ]);
  });
  out.flush();
  hub.toUser(driverId, 'driver:me', await driverSelf(driverId));
  hub.toAdmins('admin:driver', await driverMapRow(driverId));
  return driverSelf(driverId);
}
