import { pool, tx, one, many } from './db.js';
import { closeAllOffers, logEvent, queueOrderUpdate, step } from './dispatch.js';
import { commissionFor, estimateFare } from './fare.js';
import { estimateRoute, type LatLng } from './geo.js';
import { Outbox } from './hub.js';
import { badRequest, conflict, forbidden, notFound } from './lib/errors.js';
import { getSettings } from './settings.js';
import { ACTIVE_STATUSES, loadOrderView, type OrderRow, type OrderView } from './views.js';

export interface Place extends LatLng { address: string }

export async function quote(pickup: LatLng, dropoff: LatLng | null) {
  const s = await getSettings();
  if (!dropoff) return { distanceM: null, durationS: null, fare: null, source: null };
  const r = await estimateRoute(pickup, dropoff);
  return { distanceM: r.distanceM, durationS: r.durationS, fare: estimateFare(r.distanceM, s.fare), source: r.source };
}

export interface CreateOrderInput {
  passengerId: number | null;
  passengerName: string;
  passengerPhone: string;
  pickup: Place;
  dropoff: Place | null;
  note?: string;
  paymentMethod?: 'cash' | 'card' | 'line_pay' | 'jko';
  createdByAdmin?: number | null;
}

export async function createOrder(input: CreateOrderInput): Promise<OrderView> {
  const s = await getSettings();
  if (input.passengerId) {
    const active = await one(pool, `SELECT id FROM orders WHERE passenger_id = $1 AND status = ANY($2)`, [input.passengerId, ACTIVE_STATUSES]);
    if (active) throw conflict('你已經有一筆進行中的叫車', 'has_active_order');
  }
  const q = await quote(input.pickup, input.dropoff);
  const out = new Outbox();
  const id = await tx(async (c) => {
    const row = await one<{ id: number }>(
      c,
      `INSERT INTO orders (passenger_id, passenger_name, passenger_phone, created_by_admin, status, dispatch_mode, dispatch_deadline,
                           pickup_lat, pickup_lng, pickup_address, dropoff_lat, dropoff_lng, dropoff_address, note,
                           est_distance_m, est_duration_s, est_fare, payment_method)
       VALUES ($1, $2, $3, $4, 'dispatching', $5, now() + make_interval(secs => $6), $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
       RETURNING id`,
      [
        input.passengerId,
        input.passengerName,
        input.passengerPhone,
        input.createdByAdmin ?? null,
        s.dispatchMode,
        s.maxWaitS,
        input.pickup.lat,
        input.pickup.lng,
        input.pickup.address,
        input.dropoff?.lat ?? null,
        input.dropoff?.lng ?? null,
        input.dropoff?.address ?? '',
        input.note ?? '',
        q.distanceM,
        q.durationS,
        q.fare,
        input.paymentMethod ?? 'cash',
      ],
    );
    await logEvent(c, row!.id, 'created', input.createdByAdmin ?? input.passengerId, { mode: s.dispatchMode });
    await queueOrderUpdate(c, out, row!.id);
    return row!.id;
  });
  out.flush();
  await step(id);
  return (await loadOrderView(pool, id))!;
}

/** 司機接單：資料庫層級鎖單，同一筆訂單只會有一位司機成功 */
export async function acceptOffer(driverId: number, orderId: number): Promise<OrderView> {
  const out = new Outbox();
  await tx(async (c) => {
    // 先鎖訂單再鎖派單，所有交易都照這個順序上鎖才不會互相卡死
    const current = await one<{ status: string }>(c, `SELECT status FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
    const offer = await one<{ response: string | null; expires_at: Date }>(
      c,
      `SELECT response, expires_at FROM order_offers WHERE order_id = $1 AND driver_id = $2 FOR UPDATE`,
      [orderId, driverId],
    );
    if (!offer) throw notFound('沒有這筆派單');
    if (!current || current.status !== 'dispatching') {
      if (current?.status === 'cancelled') throw conflict('乘客已經取消這筆叫車', 'cancelled');
      throw conflict('手慢了，這筆訂單已被其他司機接走', 'taken');
    }
    if (offer.response !== null || new Date(offer.expires_at).getTime() <= Date.now()) {
      throw conflict('這筆派單已經失效', 'offer_expired');
    }
    const order = await one<OrderRow>(
      c,
      `UPDATE orders SET status = 'accepted', driver_id = $2, accepted_at = now()
        WHERE id = $1 AND status = 'dispatching' RETURNING *`,
      [orderId, driverId],
    );
    if (!order) throw conflict('手慢了，這筆訂單已被其他司機接走', 'taken');
    const d = await one(
      c,
      `UPDATE drivers SET current_order_id = $1
        WHERE user_id = $2 AND current_order_id IS NULL AND online AND status = 'approved' RETURNING user_id`,
      [orderId, driverId],
    );
    if (!d) throw conflict('你目前有進行中的訂單，或尚未上線', 'driver_busy');
    await c.query(`UPDATE order_offers SET response = 'accepted', responded_at = now() WHERE order_id = $1 AND driver_id = $2`, [orderId, driverId]);
    await closeAllOffers(c, out, orderId, 'taken', driverId);
    // 司機身上其他還沒回覆的派單一併關閉
    const others = await many<{ order_id: number }>(
      c,
      `UPDATE order_offers SET response = 'closed', responded_at = now()
        WHERE driver_id = $1 AND response IS NULL RETURNING order_id`,
      [driverId],
    );
    for (const o of others) out.user(driverId, 'offer:closed', { orderId: o.order_id, reason: 'busy' });
    await logEvent(c, orderId, 'accepted', driverId);
    await queueOrderUpdate(c, out, orderId);
  });
  out.flush();
  return (await loadOrderView(pool, orderId))!;
}

export async function declineOffer(driverId: number, orderId: number): Promise<void> {
  const r = await pool.query(
    `UPDATE order_offers SET response = 'declined', responded_at = now()
      WHERE order_id = $1 AND driver_id = $2 AND response IS NULL`,
    [orderId, driverId],
  );
  if (r.rowCount) {
    await logEvent(pool, orderId, 'declined', driverId);
    await step(orderId);
  }
}

async function driverTransition(
  driverId: number,
  orderId: number,
  from: string,
  to: string,
  stampColumn: 'arrived_at' | 'started_at',
  event: string,
): Promise<OrderView> {
  const out = new Outbox();
  await tx(async (c) => {
    const o = await one(
      c,
      `UPDATE orders SET status = $3, ${stampColumn} = now() WHERE id = $1 AND driver_id = $2 AND status = $4 RETURNING id`,
      [orderId, driverId, to, from],
    );
    if (!o) throw conflict('訂單狀態已經改變，請重新整理', 'bad_state');
    await logEvent(c, orderId, event, driverId);
    await queueOrderUpdate(c, out, orderId);
  });
  out.flush();
  return (await loadOrderView(pool, orderId))!;
}

export const driverArrive = (driverId: number, orderId: number) => driverTransition(driverId, orderId, 'accepted', 'arrived', 'arrived_at', 'arrived');
export const driverStartTrip = (driverId: number, orderId: number) => driverTransition(driverId, orderId, 'arrived', 'on_trip', 'started_at', 'started');

/** 完成行程：記錄跳表車資，從司機點數扣抽成 */
export async function driverComplete(driverId: number, orderId: number, finalFare: number): Promise<OrderView> {
  if (!Number.isInteger(finalFare) || finalFare < 0 || finalFare > 100000) throw badRequest('請輸入正確的跳表金額');
  const s = await getSettings();
  const points = commissionFor(finalFare, s.commissionPercent);
  const out = new Outbox();
  await tx(async (c) => {
    const o = await one(
      c,
      `UPDATE orders SET status = 'completed', completed_at = now(), final_fare = $3, commission_points = $4
        WHERE id = $1 AND driver_id = $2 AND status = 'on_trip' RETURNING id`,
      [orderId, driverId, finalFare, points],
    );
    if (!o) throw conflict('訂單狀態已經改變，請重新整理', 'bad_state');
    const d = await one<{ points: number }>(
      c,
      `UPDATE drivers SET points = points - $2, current_order_id = NULL WHERE user_id = $1 RETURNING points`,
      [driverId, points],
    );
    await c.query(
      `INSERT INTO point_ledger (driver_id, delta, balance_after, reason, order_id, note) VALUES ($1, $2, $3, 'commission', $4, $5)`,
      [driverId, -points, d!.points, orderId, `抽成 ${s.commissionPercent}%`],
    );
    await logEvent(c, orderId, 'completed', driverId, { finalFare, points });
    await queueOrderUpdate(c, out, orderId);
    out.user(driverId, 'driver:points', { points: d!.points });
  });
  out.flush();
  return (await loadOrderView(pool, orderId))!;
}

async function releaseDriver(c: import('pg').PoolClient, driverId: number | null, orderId: number) {
  if (!driverId) return;
  await c.query(`UPDATE drivers SET current_order_id = NULL WHERE user_id = $1 AND current_order_id = $2`, [driverId, orderId]);
}

export async function cancelByPassenger(passengerId: number, orderId: number, reason = ''): Promise<OrderView> {
  const out = new Outbox();
  await tx(async (c) => {
    const o = await one<OrderRow>(c, `SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
    if (!o) throw notFound();
    if (o.passenger_id !== passengerId) throw forbidden();
    if (!['dispatching', 'accepted', 'arrived'].includes(o.status)) throw conflict('行程已經開始或結束，不能取消', 'bad_state');
    await c.query(
      `UPDATE orders SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'passenger', cancel_reason = $2 WHERE id = $1`,
      [orderId, reason],
    );
    await closeAllOffers(c, out, orderId, 'cancelled');
    await releaseDriver(c, o.driver_id, orderId);
    await logEvent(c, orderId, 'cancelled', passengerId, { by: 'passenger', reason });
    await queueOrderUpdate(c, out, orderId);
  });
  out.flush();
  return (await loadOrderView(pool, orderId))!;
}

/** 司機在載到乘客前取消：訂單重新派給其他司機 */
export async function cancelByDriver(driverId: number, orderId: number, reason = ''): Promise<OrderView> {
  const s = await getSettings();
  const out = new Outbox();
  await tx(async (c) => {
    const o = await one<OrderRow>(c, `SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
    if (!o) throw notFound();
    if (o.driver_id !== driverId) throw forbidden();
    if (!['accepted', 'arrived'].includes(o.status)) throw conflict('行程已經開始或結束，不能取消', 'bad_state');
    await c.query(
      `UPDATE orders SET status = 'dispatching', driver_id = NULL, accepted_at = NULL, arrived_at = NULL,
              dispatch_deadline = now() + make_interval(secs => $2) WHERE id = $1`,
      [orderId, s.maxWaitS],
    );
    await releaseDriver(c, driverId, orderId);
    await logEvent(c, orderId, 'driver_cancelled', driverId, { reason });
    await queueOrderUpdate(c, out, orderId, [driverId]);
  });
  out.flush();
  await step(orderId);
  return (await loadOrderView(pool, orderId))!;
}

export async function cancelByAdmin(adminId: number, orderId: number, reason = ''): Promise<OrderView> {
  const out = new Outbox();
  await tx(async (c) => {
    const o = await one<OrderRow>(c, `SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
    if (!o) throw notFound();
    if (!ACTIVE_STATUSES.includes(o.status)) throw conflict('訂單已經結束', 'bad_state');
    await c.query(
      `UPDATE orders SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'admin', cancel_reason = $2 WHERE id = $1`,
      [orderId, reason],
    );
    await closeAllOffers(c, out, orderId, 'cancelled');
    await releaseDriver(c, o.driver_id, orderId);
    await logEvent(c, orderId, 'cancelled', adminId, { by: 'admin', reason });
    await queueOrderUpdate(c, out, orderId);
  });
  out.flush();
  return (await loadOrderView(pool, orderId))!;
}

/** 客服人工指派：直接指定司機（訂單須在派單中或無人接單） */
export async function adminAssign(adminId: number, orderId: number, driverId: number): Promise<OrderView> {
  const out = new Outbox();
  await tx(async (c) => {
    const o = await one<OrderRow>(c, `SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
    if (!o) throw notFound();
    if (!['dispatching', 'no_driver'].includes(o.status)) throw conflict('這筆訂單已經有司機或已結束', 'bad_state');
    const d = await one(
      c,
      `UPDATE drivers SET current_order_id = $1
        WHERE user_id = $2 AND current_order_id IS NULL AND status = 'approved' RETURNING user_id`,
      [orderId, driverId],
    );
    if (!d) throw conflict('這位司機目前不能接單（有進行中的訂單或未通過審核）', 'driver_busy');
    await c.query(`UPDATE orders SET status = 'accepted', driver_id = $2, accepted_at = now() WHERE id = $1`, [orderId, driverId]);
    await c.query(
      `INSERT INTO order_offers (order_id, driver_id, distance_m, expires_at, response, responded_at)
       VALUES ($1, $2, 0, now(), 'accepted', now())
       ON CONFLICT (order_id, driver_id) DO UPDATE SET response = 'accepted', responded_at = now()`,
      [orderId, driverId],
    );
    await closeAllOffers(c, out, orderId, 'taken', driverId);
    await logEvent(c, orderId, 'assigned', adminId, { driverId });
    await queueOrderUpdate(c, out, orderId);
  });
  out.flush();
  return (await loadOrderView(pool, orderId))!;
}

/** 無人接單的訂單重新派單 */
export async function redispatch(actorId: number, orderId: number): Promise<OrderView> {
  const s = await getSettings();
  const r = await pool.query(
    `UPDATE orders SET status = 'dispatching', dispatch_mode = $3, dispatch_deadline = now() + make_interval(secs => $2)
      WHERE id = $1 AND status = 'no_driver' RETURNING id`,
    [orderId, s.maxWaitS, s.dispatchMode],
  );
  if (!r.rowCount) throw conflict('只有無人接單的訂單可以重新派單', 'bad_state');
  await logEvent(pool, orderId, 'redispatch', actorId);
  await step(orderId);
  const view = (await loadOrderView(pool, orderId))!;
  const out = new Outbox();
  await queueOrderUpdate(pool, out, orderId);
  out.flush();
  return view;
}

export async function rateOrder(passengerId: number, orderId: number, rating: number, comment: string): Promise<OrderView> {
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw badRequest('評分要在 1 到 5 顆星之間');
  await tx(async (c) => {
    const o = await one<OrderRow>(
      c,
      `UPDATE orders SET rating = $3, rating_comment = $4
        WHERE id = $1 AND passenger_id = $2 AND status = 'completed' AND rating IS NULL RETURNING *`,
      [orderId, passengerId, rating, comment.slice(0, 500)],
    );
    if (!o) throw conflict('這筆訂單不能評分，或已經評過分了', 'bad_state');
    await c.query(`UPDATE drivers SET rating_sum = rating_sum + $2, rating_count = rating_count + 1 WHERE user_id = $1`, [o.driver_id, rating]);
    await logEvent(c, orderId, 'rated', passengerId, { rating });
  });
  return (await loadOrderView(pool, orderId))!;
}
