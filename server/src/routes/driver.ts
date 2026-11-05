import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth.js';
import { pool, many } from '../db.js';
import { driverState, saveDriverProfile, setOnline, updateLocation } from '../drivers.js';
import { idParam, parse } from '../lib/validate.js';
import { acceptOffer, cancelByDriver, declineOffer, driverArrive, driverComplete, driverStartTrip } from '../orders.js';
import { orderView, type OrderRow } from '../views.js';

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional();

export async function driverRoutes(app: FastifyInstance) {
  app.get('/api/driver/state', async (req) => {
    const u = await requireUser(req, 'driver');
    return driverState(u.id);
  });

  app.put('/api/driver/profile', async (req) => {
    const u = await requireUser(req, 'driver');
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(30),
        plate: z.string().min(4).max(12),
        carModel: z.string().trim().max(40).default(''),
        carColor: z.string().trim().max(20).default(''),
        licenseNo: z.string().trim().min(1).max(30),
        permitNo: z.string().trim().min(1).max(30),
        permitExpiresOn: dateStr,
        insuranceExpiresOn: dateStr,
      }),
      req.body,
    );
    return { me: await saveDriverProfile(u.id, body) };
  });

  app.post('/api/driver/online', async (req) => {
    const u = await requireUser(req, 'driver');
    const body = parse(z.object({ online: z.boolean() }), req.body);
    return { me: await setOnline(u.id, body.online) };
  });

  app.post('/api/driver/location', async (req) => {
    const u = await requireUser(req, 'driver');
    const body = parse(z.object({ lat: z.number(), lng: z.number(), heading: z.number().nullable().default(null) }), req.body);
    await updateLocation(u.id, body.lat, body.lng, body.heading);
    return { ok: true };
  });

  app.post('/api/driver/offers/:id/accept', async (req) => {
    const u = await requireUser(req, 'driver');
    const { id } = parse(idParam, req.params);
    return { order: await acceptOffer(u.id, id) };
  });

  app.post('/api/driver/offers/:id/decline', async (req) => {
    const u = await requireUser(req, 'driver');
    const { id } = parse(idParam, req.params);
    await declineOffer(u.id, id);
    return { ok: true };
  });

  app.post('/api/driver/orders/:id/arrive', async (req) => {
    const u = await requireUser(req, 'driver');
    const { id } = parse(idParam, req.params);
    return { order: await driverArrive(u.id, id) };
  });

  app.post('/api/driver/orders/:id/start', async (req) => {
    const u = await requireUser(req, 'driver');
    const { id } = parse(idParam, req.params);
    return { order: await driverStartTrip(u.id, id) };
  });

  app.post('/api/driver/orders/:id/complete', async (req) => {
    const u = await requireUser(req, 'driver');
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ finalFare: z.number().int().min(0).max(100000) }), req.body);
    return { order: await driverComplete(u.id, id, body.finalFare) };
  });

  app.post('/api/driver/orders/:id/cancel', async (req) => {
    const u = await requireUser(req, 'driver');
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ reason: z.string().max(200).default('') }), req.body ?? {});
    return { order: await cancelByDriver(u.id, id, body.reason) };
  });

  app.get('/api/driver/orders', async (req) => {
    const u = await requireUser(req, 'driver');
    const rows = await many<OrderRow>(pool, `SELECT * FROM orders WHERE driver_id = $1 ORDER BY created_at DESC LIMIT 50`, [u.id]);
    return { orders: rows.map((r) => orderView(r)) };
  });

  app.get('/api/driver/ledger', async (req) => {
    const u = await requireUser(req, 'driver');
    const rows = await many(
      pool,
      `SELECT id, delta, balance_after AS "balanceAfter", reason, order_id AS "orderId", note, created_at AS "createdAt"
         FROM point_ledger WHERE driver_id = $1 ORDER BY id DESC LIMIT 100`,
      [u.id],
    );
    return { entries: rows };
  });
}
