import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth.js';
import { pool, one, many } from '../db.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { idParam, parse, paymentSchema, placeSchema } from '../lib/validate.js';
import { cancelByPassenger, createOrder, rateOrder } from '../orders.js';
import { ACTIVE_STATUSES, loadOrderView, orderView, type OrderRow } from '../views.js';

export async function passengerRoutes(app: FastifyInstance) {
  app.post('/api/orders', async (req) => {
    const u = await requireUser(req, 'passenger');
    const body = parse(
      z.object({
        pickup: placeSchema,
        dropoff: placeSchema.nullable(),
        note: z.string().max(200).default(''),
        paymentMethod: paymentSchema.default('cash'),
      }),
      req.body,
    );
    if (!u.name) throw badRequest('請先填寫稱呼，讓司機知道怎麼稱呼你', 'need_name');
    const order = await createOrder({
      passengerId: u.id,
      passengerName: u.name,
      passengerPhone: u.phone ?? '',
      pickup: body.pickup,
      dropoff: body.dropoff,
      note: body.note,
      paymentMethod: body.paymentMethod,
    });
    return { order };
  });

  app.get('/api/orders/current', async (req) => {
    const u = await requireUser(req, 'passenger');
    const row = await one<{ id: number }>(
      pool,
      `SELECT id FROM orders WHERE passenger_id = $1
         AND (status = ANY($2) OR (status IN ('completed', 'no_driver') AND coalesce(completed_at, created_at) > now() - interval '30 minutes' AND rating IS NULL))
       ORDER BY created_at DESC LIMIT 1`,
      [u.id, ACTIVE_STATUSES],
    );
    return { order: row ? await loadOrderView(pool, row.id) : null };
  });

  app.get('/api/orders', async (req) => {
    const u = await requireUser(req, 'passenger');
    const rows = await many<OrderRow>(pool, `SELECT * FROM orders WHERE passenger_id = $1 ORDER BY created_at DESC LIMIT 50`, [u.id]);
    return { orders: rows.map((r) => orderView(r)) };
  });

  app.get('/api/orders/:id', async (req) => {
    const u = await requireUser(req, 'passenger');
    const { id } = parse(idParam, req.params);
    const view = await loadOrderView(pool, id);
    if (!view) throw notFound();
    if (view.passengerId !== u.id) throw forbidden();
    return { order: view };
  });

  app.post('/api/orders/:id/cancel', async (req) => {
    const u = await requireUser(req, 'passenger');
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ reason: z.string().max(200).default('') }), req.body ?? {});
    return { order: await cancelByPassenger(u.id, id, body.reason) };
  });

  app.post('/api/orders/:id/rate', async (req) => {
    const u = await requireUser(req, 'passenger');
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ rating: z.number().int().min(1).max(5), comment: z.string().max(500).default('') }), req.body);
    return { order: await rateOrder(u.id, id, body.rating, body.comment) };
  });

  /** 申訴與意見回饋（乘客、司機都可以送） */
  app.post('/api/complaints', async (req) => {
    const u = await requireUser(req, 'passenger', 'driver');
    const body = parse(z.object({ orderId: z.number().int().positive().nullable().default(null), content: z.string().trim().min(5).max(2000) }), req.body);
    if (body.orderId) {
      const o = await one(pool, `SELECT 1 FROM orders WHERE id = $1 AND (passenger_id = $2 OR driver_id = $2)`, [body.orderId, u.id]);
      if (!o) throw forbidden('只能針對自己的訂單申訴');
    }
    const row = await one<{ id: number }>(
      pool,
      `INSERT INTO complaints (order_id, reporter_id, contact, content) VALUES ($1, $2, $3, $4) RETURNING id`,
      [body.orderId, u.id, u.phone ?? '', body.content],
    );
    return { id: row!.id };
  });
}
