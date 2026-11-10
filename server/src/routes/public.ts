import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { adminLogin, requestOtp, requireUser, verifyOtp } from '../auth.js';
import { config } from '../config.js';
import { pool, many } from '../db.js';
import { reverseGeocode, searchAddress } from '../geo.js';
import { parse, placeSchema } from '../lib/validate.js';
import { quote } from '../orders.js';
import { getSettings } from '../settings.js';

export async function publicRoutes(app: FastifyInstance) {
  app.get('/api/health', async () => {
    await pool.query('SELECT 1');
    return { ok: true };
  });

  app.get('/api/config', async () => {
    const s = await getSettings();
    return {
      serviceArea: s.serviceArea,
      fare: s.fare,
      supportPhone: s.supportPhone,
      mapsSearch: Boolean(config.googleMapsKey),
      smsLive: config.smsProvider !== 'console',
      testMode: config.testMode,
    };
  });

  app.post(
    '/api/auth/otp',
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (req) => {
      const body = parse(z.object({ phone: z.string() }), req.body);
      return requestOtp(body.phone);
    },
  );

  app.post(
    '/api/auth/verify',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) => {
      const body = parse(z.object({ phone: z.string(), code: z.string().min(4).max(8), as: z.enum(['passenger', 'driver']) }), req.body);
      return verifyOtp(body.phone, body.code, body.as);
    },
  );

  app.post(
    '/api/auth/admin',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) => {
      const body = parse(z.object({ username: z.string().min(1), password: z.string().min(1) }), req.body);
      return adminLogin(body.username, body.password);
    },
  );

  app.get('/api/me', async (req) => {
    const u = await requireUser(req);
    return { user: u };
  });

  app.patch('/api/me', async (req) => {
    const u = await requireUser(req, 'passenger', 'driver');
    const body = parse(z.object({ name: z.string().trim().min(1).max(30) }), req.body);
    await pool.query('UPDATE users SET name = $2 WHERE id = $1', [u.id, body.name]);
    return { user: { ...u, name: body.name } };
  });

  app.get('/api/places', async () => {
    return { places: await many(pool, 'SELECT id, name, address, lat, lng FROM places ORDER BY sort, id') };
  });

  app.get('/api/geo/search', async (req) => {
    const q = parse(z.object({ q: z.string().trim().min(1).max(80), lat: z.coerce.number().optional(), lng: z.coerce.number().optional() }), req.query);
    const s = await getSettings();
    const like = `%${q.q}%`;
    const local = await many(pool, `SELECT name, address, lat, lng FROM places WHERE name ILIKE $1 OR address ILIKE $1 ORDER BY sort LIMIT 5`, [like]);
    const near = { lat: q.lat ?? s.serviceArea.lat, lng: q.lng ?? s.serviceArea.lng };
    const remote = await searchAddress(q.q, near).catch(() => []);
    return { results: [...local, ...remote] };
  });

  app.get('/api/geo/reverse', async (req) => {
    const q = parse(z.object({ lat: z.coerce.number(), lng: z.coerce.number() }), req.query);
    return { address: await reverseGeocode(q).catch(() => null) };
  });

  app.post('/api/quote', async (req) => {
    const body = parse(z.object({ pickup: placeSchema, dropoff: placeSchema.nullable() }), req.body);
    return quote(body.pickup, body.dropoff);
  });
}
