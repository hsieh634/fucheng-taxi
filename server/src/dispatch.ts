import type pg from 'pg';
import { pool, tx, many, one, type Db } from './db.js';
import { haversineM } from './geo.js';
import { Outbox } from './hub.js';
import { getSettings, type Settings } from './settings.js';
import { loadOrderView, offerView, type OrderRow } from './views.js';

export async function logEvent(db: Db, orderId: number, type: string, actorId: number | null, data: Record<string, unknown> = {}) {
  await db.query('INSERT INTO order_events (order_id, type, actor_id, data) VALUES ($1, $2, $3, $4)', [orderId, type, actorId, data]);
}

/** 把訂單最新狀態通知乘客、司機、後台 */
export async function queueOrderUpdate(db: Db, out: Outbox, orderId: number, extraDriverIds: number[] = []) {
  const view = await loadOrderView(db, orderId);
  if (!view) return;
  out.user(view.passengerId, 'order:update', view);
  if (view.driverId) out.user(view.driverId, 'order:update', view);
  for (const id of extraDriverIds) if (id !== view.driverId) out.user(id, 'order:update', view);
  out.admins('admin:order', view);
}

interface Candidate { driverId: number; distanceM: number }

/** 找出可以派單的空車，依距離排序 */
export async function findCandidates(db: Db, order: OrderRow, s: Settings): Promise<Candidate[]> {
  const dLat = s.radiusM / 111_000;
  const dLng = s.radiusM / (111_000 * Math.cos((order.pickup_lat * Math.PI) / 180));
  const rows = await many<{ user_id: number; lat: number; lng: number }>(
    db,
    `SELECT d.user_id, d.lat, d.lng
       FROM drivers d JOIN users u ON u.id = d.user_id
      WHERE d.status = 'approved' AND d.online AND d.current_order_id IS NULL AND NOT u.disabled
        AND d.location_at > now() - make_interval(secs => $1)
        AND d.points >= $2
        AND d.lat BETWEEN $3 AND $4 AND d.lng BETWEEN $5 AND $6
        AND NOT EXISTS (SELECT 1 FROM order_offers o WHERE o.order_id = $7 AND o.driver_id = d.user_id)
        AND ($8 = 'broadcast' OR NOT EXISTS (
              SELECT 1 FROM order_offers p WHERE p.driver_id = d.user_id AND p.response IS NULL AND p.expires_at > now()))`,
    [
      s.locationFreshS,
      s.minPoints,
      order.pickup_lat - dLat,
      order.pickup_lat + dLat,
      order.pickup_lng - dLng,
      order.pickup_lng + dLng,
      order.id,
      order.dispatch_mode,
    ],
  );
  const pickup = { lat: order.pickup_lat, lng: order.pickup_lng };
  return rows
    .map((r) => ({ driverId: r.user_id, distanceM: Math.round(haversineM(pickup, r)) }))
    .filter((c) => c.distanceM <= s.radiusM)
    .sort((a, b) => a.distanceM - b.distanceM);
}

/**
 * 推進一筆派單中的訂單：處理逾時、發出新的派單、或宣告無人接單。
 * 搶單制：推播給所有符合條件的空車，有效到訂單截止時間；之後才上線的司機也會收到。
 * 自動派單：一次只派給最近的一位，逾時或婉拒就換下一位。
 */
export async function step(orderId: number): Promise<void> {
  const out = new Outbox();
  const s = await getSettings();
  await tx(async (c) => {
    const order = await one<OrderRow>(c, `SELECT * FROM orders WHERE id = $1 AND status = 'dispatching' FOR UPDATE SKIP LOCKED`, [orderId]);
    if (!order) return;

    const expired = await many<{ driver_id: number }>(
      c,
      `UPDATE order_offers SET response = 'expired', responded_at = now()
        WHERE order_id = $1 AND response IS NULL AND expires_at <= now() RETURNING driver_id`,
      [orderId],
    );
    for (const e of expired) out.user(e.driver_id, 'offer:closed', { orderId, reason: 'expired' });

    if (new Date(order.dispatch_deadline).getTime() <= Date.now()) {
      await closeAllOffers(c, out, orderId, 'no_driver');
      await c.query(`UPDATE orders SET status = 'no_driver' WHERE id = $1`, [orderId]);
      await logEvent(c, orderId, 'no_driver', null);
      await queueOrderUpdate(c, out, orderId);
      return;
    }

    if (order.dispatch_mode === 'nearest') {
      const pending = await one(c, `SELECT 1 FROM order_offers WHERE order_id = $1 AND response IS NULL AND expires_at > now()`, [orderId]);
      if (pending) return;
    }

    const candidates = await findCandidates(c, order, s);
    const chosen = order.dispatch_mode === 'broadcast' ? candidates : candidates.slice(0, 1);
    if (!chosen.length) return;

    const deadline = new Date(order.dispatch_deadline);
    const expiresAt =
      order.dispatch_mode === 'broadcast' ? deadline : new Date(Math.min(deadline.getTime(), Date.now() + s.offerTimeoutS * 1000));

    for (const cand of chosen) {
      await c.query(
        `INSERT INTO order_offers (order_id, driver_id, distance_m, expires_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [orderId, cand.driverId, cand.distanceM, expiresAt],
      );
      out.user(cand.driverId, 'offer:new', offerView(order, cand.distanceM, expiresAt));
    }
    await logEvent(c, orderId, 'offered', null, { drivers: chosen.map((x) => x.driverId), mode: order.dispatch_mode });
    out.admins('admin:offers', { orderId, drivers: chosen });
  });
  out.flush();
}

export async function closeAllOffers(c: pg.PoolClient, out: Outbox, orderId: number, reason: string, exceptDriverId?: number) {
  const closed = await many<{ driver_id: number }>(
    c,
    `UPDATE order_offers SET response = 'closed', responded_at = now()
      WHERE order_id = $1 AND response IS NULL AND ($2::bigint IS NULL OR driver_id <> $2) RETURNING driver_id`,
    [orderId, exceptDriverId ?? null],
  );
  for (const r of closed) out.user(r.driver_id, 'offer:closed', { orderId, reason });
}

/** 檢查所有派單中的訂單（由計時器每秒呼叫） */
export async function sweep(): Promise<void> {
  const ids = await many<{ id: number }>(pool, `SELECT id FROM orders WHERE status = 'dispatching' ORDER BY id`);
  for (const { id } of ids) {
    try {
      await step(id);
    } catch (e) {
      console.error(`派單處理失敗 #${id}`, e);
    }
  }
}

let timer: NodeJS.Timeout | null = null;
let running = false;

export function startDispatcher(intervalMs: number) {
  if (timer) return;
  timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await sweep();
    } catch (e) {
      console.error('派單計時器錯誤', e);
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref();
}

export function stopDispatcher() {
  if (timer) clearInterval(timer);
  timer = null;
}
