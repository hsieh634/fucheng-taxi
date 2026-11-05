import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { normalizePhone, requireUser } from '../auth.js';
import { pool, one, many } from '../db.js';
import { adjustPoints, driverSelf, setDriverStatus } from '../drivers.js';
import { notFound } from '../lib/errors.js';
import { idParam, parse, paymentSchema, placeSchema } from '../lib/validate.js';
import { adminAssign, cancelByAdmin, createOrder, redispatch } from '../orders.js';
import { getSettings, settingsSchema, updateSettings } from '../settings.js';
import { ACTIVE_STATUSES, loadOrderView, orderView, type OrderRow } from '../views.js';

const TAIPEI_DAY = `date_trunc('day', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei'`;

const STATUS_TEXT: Record<string, string> = {
  dispatching: '派單中',
  accepted: '前往上車點',
  arrived: '已抵達',
  on_trip: '行程中',
  completed: '已完成',
  cancelled: '已取消',
  no_driver: '無人接單',
};
const PAY_TEXT: Record<string, string> = { cash: '現金', card: '信用卡', line_pay: 'LINE Pay', jko: '街口支付' };

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  // 避免試算表公式注入
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function adminRoutes(app: FastifyInstance) {
  app.addHook('preHandler', async (req) => {
    if (req.url.startsWith('/api/admin')) (req as any).admin = await requireUser(req, 'admin');
  });
  const adminOf = (req: any) => req.admin as { id: number };

  app.get('/api/admin/overview', async () => {
    const stats = await one(
      pool,
      `SELECT
         count(*) FILTER (WHERE status = ANY($1))::int AS active,
         count(*) FILTER (WHERE status = 'completed' AND completed_at >= ${TAIPEI_DAY})::int AS "completedToday",
         count(*) FILTER (WHERE status = 'no_driver' AND created_at >= ${TAIPEI_DAY})::int AS "noDriverToday",
         count(*) FILTER (WHERE status = 'cancelled' AND created_at >= ${TAIPEI_DAY})::int AS "cancelledToday",
         coalesce(sum(final_fare) FILTER (WHERE status = 'completed' AND completed_at >= ${TAIPEI_DAY}), 0)::int AS "fareToday",
         coalesce(sum(commission_points) FILTER (WHERE status = 'completed' AND completed_at >= ${TAIPEI_DAY}), 0)::int AS "commissionToday"
       FROM orders`,
      [ACTIVE_STATUSES],
    );
    const s = await getSettings();
    const drivers = await many(
      pool,
      `SELECT u.id, u.name, u.phone, d.plate, d.status, d.online, d.current_order_id AS "currentOrderId", d.points, d.lat, d.lng,
              d.location_at AS "locationAt", o.status AS "orderStatus",
              (d.location_at > now() - make_interval(secs => $1)) AS fresh
         FROM users u JOIN drivers d ON d.user_id = u.id LEFT JOIN orders o ON o.id = d.current_order_id
        WHERE d.status = 'approved' AND (d.online OR d.current_order_id IS NOT NULL)
        ORDER BY u.name`,
      [s.locationFreshS],
    );
    const active = await many<OrderRow>(pool, `SELECT * FROM orders WHERE status = ANY($1) ORDER BY created_at DESC`, [ACTIVE_STATUSES]);
    const pending = await one(pool, `SELECT count(*)::int AS n FROM drivers WHERE status = 'pending'`);
    const openComplaints = await one(pool, `SELECT count(*)::int AS n FROM complaints WHERE status = 'open'`);
    return {
      stats: { ...stats, pendingDrivers: pending?.n ?? 0, openComplaints: openComplaints?.n ?? 0 },
      drivers,
      activeOrders: await Promise.all(active.map((o) => loadOrderView(pool, o.id))),
    };
  });

  app.get('/api/admin/orders', async (req) => {
    const q = parse(
      z.object({
        status: z.string().optional(),
        q: z.string().trim().max(50).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      req.query,
    );
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.status) {
      params.push(q.status.split(','));
      where.push(`o.status = ANY($${params.length})`);
    }
    if (q.from) {
      params.push(q.from);
      where.push(`o.created_at >= ($${params.length}::date::timestamp AT TIME ZONE 'Asia/Taipei')`);
    }
    if (q.to) {
      params.push(q.to);
      where.push(`o.created_at < (($${params.length}::date + 1)::timestamp AT TIME ZONE 'Asia/Taipei')`);
    }
    if (q.q) {
      params.push(`%${q.q}%`);
      const n = params.length;
      where.push(`(o.passenger_phone ILIKE $${n} OR o.passenger_name ILIKE $${n} OR o.pickup_address ILIKE $${n} OR o.dropoff_address ILIKE $${n} OR d.plate ILIKE $${n} OR o.id::text = $${n + 1})`);
      params.push(q.q);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    params.push(q.limit, q.offset);
    const rows = await many<OrderRow & { plate: string | null; driver_name: string | null; total: number }>(
      pool,
      `SELECT o.*, d.plate, u.name AS driver_name, count(*) OVER()::int AS total
         FROM orders o LEFT JOIN drivers d ON d.user_id = o.driver_id LEFT JOIN users u ON u.id = o.driver_id
         ${whereSql}
        ORDER BY o.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return {
      total: rows[0]?.total ?? 0,
      orders: rows.map((r) => ({ ...orderView(r), driverName: r.driver_name, plate: r.plate })),
    };
  });

  app.get('/api/admin/orders/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const order = await loadOrderView(pool, id);
    if (!order) throw notFound();
    const events = await many(
      pool,
      `SELECT e.id, e.type, e.data, e.created_at AS "createdAt", u.name AS "actorName", u.role AS "actorRole"
         FROM order_events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.order_id = $1 ORDER BY e.id`,
      [id],
    );
    const offers = await many(
      pool,
      `SELECT f.driver_id AS "driverId", u.name, d.plate, f.distance_m AS "distanceM", f.created_at AS "createdAt",
              f.expires_at AS "expiresAt", f.response, f.responded_at AS "respondedAt"
         FROM order_offers f JOIN users u ON u.id = f.driver_id JOIN drivers d ON d.user_id = f.driver_id
        WHERE f.order_id = $1 ORDER BY f.created_at, f.distance_m`,
      [id],
    );
    return { order, events, offers };
  });

  /** 客服代客叫車（電話或 LINE 進來的單） */
  app.post('/api/admin/orders', async (req) => {
    const body = parse(
      z.object({
        passengerName: z.string().trim().min(1).max(30),
        passengerPhone: z.string(),
        pickup: placeSchema,
        dropoff: placeSchema.nullable(),
        note: z.string().max(200).default(''),
        paymentMethod: paymentSchema.default('cash'),
      }),
      req.body,
    );
    const phone = normalizePhone(body.passengerPhone);
    const passenger = await one<{ id: number }>(pool, `SELECT id FROM users WHERE phone = $1 AND role = 'passenger'`, [phone]);
    // 乘客若已註冊，訂單會出現在他的 App 裡，可以看司機位置
    const order = await createOrder({
      passengerId: passenger?.id ?? null,
      passengerName: body.passengerName,
      passengerPhone: phone,
      pickup: body.pickup,
      dropoff: body.dropoff,
      note: body.note,
      paymentMethod: body.paymentMethod,
      createdByAdmin: adminOf(req).id,
    });
    return { order };
  });

  app.post('/api/admin/orders/:id/assign', async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ driverId: z.number().int().positive() }), req.body);
    return { order: await adminAssign(adminOf(req).id, id, body.driverId) };
  });

  app.post('/api/admin/orders/:id/cancel', async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ reason: z.string().max(200).default('') }), req.body ?? {});
    return { order: await cancelByAdmin(adminOf(req).id, id, body.reason) };
  });

  app.post('/api/admin/orders/:id/redispatch', async (req) => {
    const { id } = parse(idParam, req.params);
    return { order: await redispatch(adminOf(req).id, id) };
  });

  app.get('/api/admin/drivers', async (req) => {
    const q = parse(z.object({ status: z.enum(['pending', 'approved', 'suspended']).optional(), q: z.string().trim().max(50).optional() }), req.query);
    const params: unknown[] = [];
    const where: string[] = [];
    if (q.status) {
      params.push(q.status);
      where.push(`d.status = $${params.length}`);
    }
    if (q.q) {
      params.push(`%${q.q}%`);
      where.push(`(u.name ILIKE $${params.length} OR u.phone ILIKE $${params.length} OR d.plate ILIKE $${params.length})`);
    }
    const rows = await many(
      pool,
      `SELECT u.id, u.name, u.phone, u.created_at AS "createdAt", d.plate, d.car_model AS "carModel", d.car_color AS "carColor",
              d.license_no AS "licenseNo", d.permit_no AS "permitNo", d.permit_expires_on AS "permitExpiresOn",
              d.insurance_expires_on AS "insuranceExpiresOn", d.status, d.review_note AS "reviewNote", d.points, d.online,
              d.current_order_id AS "currentOrderId", d.location_at AS "locationAt",
              CASE WHEN d.rating_count > 0 THEN round(d.rating_sum::numeric / d.rating_count, 1) END AS rating,
              (SELECT count(*)::int FROM orders o WHERE o.driver_id = u.id AND o.status = 'completed' AND o.completed_at >= ${TAIPEI_DAY}) AS "todayCount"
         FROM users u JOIN drivers d ON d.user_id = u.id
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY (d.status = 'pending') DESC, u.name`,
      params,
    );
    return { drivers: rows };
  });

  app.get('/api/admin/drivers/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const me = await driverSelf(id);
    const ledger = await many(
      pool,
      `SELECT l.id, l.delta, l.balance_after AS "balanceAfter", l.reason, l.order_id AS "orderId", l.note, l.created_at AS "createdAt", a.name AS "adminName"
         FROM point_ledger l LEFT JOIN users a ON a.id = l.admin_id WHERE l.driver_id = $1 ORDER BY l.id DESC LIMIT 100`,
      [id],
    );
    return { driver: me, ledger };
  });

  app.post('/api/admin/drivers/:id/status', async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ status: z.enum(['approved', 'suspended', 'pending']), note: z.string().max(200).default('') }), req.body);
    return { driver: await setDriverStatus(adminOf(req).id, id, body.status, body.note) };
  });

  app.post('/api/admin/drivers/:id/points', async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(
      z.object({ delta: z.number().int(), reason: z.enum(['topup', 'adjust', 'refund']).default('topup'), note: z.string().max(200).default('') }),
      req.body,
    );
    return adjustPoints(adminOf(req).id, id, body.delta, body.reason, body.note);
  });

  app.get('/api/admin/settings', async () => ({ settings: await getSettings() }));

  app.put('/api/admin/settings', async (req) => {
    const patch = parse(settingsSchema.partial(), req.body);
    const settings = await updateSettings(patch);
    await pool.query(`INSERT INTO admin_audit (admin_id, action, data) VALUES ($1, 'settings', $2)`, [adminOf(req).id, patch]);
    return { settings };
  });

  app.get('/api/admin/places', async () => ({ places: await many(pool, 'SELECT * FROM places ORDER BY sort, id') }));

  app.post('/api/admin/places', async (req) => {
    const body = parse(z.object({ name: z.string().trim().min(1).max(50), address: z.string().max(200).default(''), lat: z.number(), lng: z.number(), sort: z.number().int().default(0) }), req.body);
    return { place: await one(pool, `INSERT INTO places (name, address, lat, lng, sort) VALUES ($1, $2, $3, $4, $5) RETURNING *`, [body.name, body.address, body.lat, body.lng, body.sort]) };
  });

  app.delete('/api/admin/places/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    await pool.query('DELETE FROM places WHERE id = $1', [id]);
    return { ok: true };
  });

  app.get('/api/admin/complaints', async (req) => {
    const q = parse(z.object({ status: z.enum(['open', 'closed']).optional() }), req.query);
    const rows = await many(
      pool,
      `SELECT c.id, c.order_id AS "orderId", c.contact, c.content, c.status, c.resolution, c.created_at AS "createdAt", c.closed_at AS "closedAt",
              r.name AS "reporterName", r.role AS "reporterRole", h.name AS "handlerName"
         FROM complaints c LEFT JOIN users r ON r.id = c.reporter_id LEFT JOIN users h ON h.id = c.handled_by
        WHERE ($1::text IS NULL OR c.status = $1) ORDER BY c.id DESC LIMIT 200`,
      [q.status ?? null],
    );
    return { complaints: rows };
  });

  app.post('/api/admin/complaints', async (req) => {
    const body = parse(z.object({ orderId: z.number().int().positive().nullable().default(null), contact: z.string().max(50).default(''), content: z.string().trim().min(2).max(2000) }), req.body);
    const row = await one(pool, `INSERT INTO complaints (order_id, contact, content, handled_by) VALUES ($1, $2, $3, $4) RETURNING id`, [body.orderId, body.contact, body.content, adminOf(req).id]);
    return { id: row.id };
  });

  app.post('/api/admin/complaints/:id/close', async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ resolution: z.string().trim().min(1).max(2000) }), req.body);
    await pool.query(`UPDATE complaints SET status = 'closed', resolution = $2, handled_by = $3, closed_at = now() WHERE id = $1`, [id, body.resolution, adminOf(req).id]);
    return { ok: true };
  });

  /** 營運資料匯出（法規要求網路平台營運資料至少保存兩年並可供查詢下載） */
  app.get('/api/admin/export/orders.csv', async (req, reply) => {
    const q = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), req.query);
    const rows = await many(
      pool,
      `SELECT o.*, d.plate, u.name AS driver_name FROM orders o
         LEFT JOIN drivers d ON d.user_id = o.driver_id LEFT JOIN users u ON u.id = o.driver_id
        WHERE o.created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Taipei') AND o.created_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Taipei')
        ORDER BY o.id`,
      [q.from, q.to],
    );
    const header = ['單號', '建立時間', '狀態', '乘客', '乘客電話', '司機', '車號', '上車地點', '下車地點', '預估距離(公尺)', '預估車資', '實收車資', '付款方式', '抽成點數', '接單時間', '抵達時間', '上車時間', '完成時間', '取消時間', '取消原因'];
    const lines = [header.join(',')];
    for (const r of rows) {
      lines.push(
        [
          r.id, r.created_at, STATUS_TEXT[r.status] ?? r.status, r.passenger_name, r.passenger_phone, r.driver_name, r.plate,
          r.pickup_address, r.dropoff_address, r.est_distance_m, r.est_fare, r.final_fare, PAY_TEXT[r.payment_method] ?? r.payment_method,
          r.commission_points, r.accepted_at, r.arrived_at, r.started_at, r.completed_at, r.cancelled_at, r.cancel_reason,
        ].map(csvCell).join(','),
      );
    }
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="orders-${q.from}-${q.to}.csv"`);
    return '﻿' + lines.join('\n');
  });
}
