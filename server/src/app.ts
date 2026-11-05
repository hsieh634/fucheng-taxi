import { existsSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { config } from './config.js';
import { AppError } from './lib/errors.js';
import { adminRoutes } from './routes/admin.js';
import { driverRoutes } from './routes/driver.js';
import { passengerRoutes } from './routes/passenger.js';
import { publicRoutes } from './routes/public.js';

export async function buildApp(opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? false,
    trustProxy: true,
    bodyLimit: 64 * 1024,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://*.tile.openstreetmap.org', 'https://*.basemaps.cartocdn.com'],
        connectSrc: ["'self'", 'wss:', 'ws:'],
        fontSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  });

  // 自動化測試會在一分鐘內建立大量帳號，所以測試時不限流
  if (config.nodeEnv !== 'test') await app.register(rateLimit, { max: 600, timeWindow: '1 minute' });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message } });
    }
    if (err.statusCode === 429) {
      return reply.status(429).send({ error: { code: 'rate_limited', message: '操作太頻繁，請稍後再試' } });
    }
    if (err.validation || err.statusCode === 400) {
      return reply.status(400).send({ error: { code: 'bad_request', message: '資料格式不正確' } });
    }
    req.log.error(err);
    if (config.nodeEnv !== 'test') console.error(err);
    return reply.status(500).send({ error: { code: 'server_error', message: '系統忙碌中，請稍後再試' } });
  });

  await app.register(publicRoutes);
  await app.register(passengerRoutes);
  await app.register(driverRoutes);
  await app.register(adminRoutes);

  // 前端網頁（npm run build 之後才會有）
  if (config.webDist && existsSync(config.webDist)) {
    await app.register(fastifyStatic, { root: config.webDist });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/socket.io')) {
        return reply.status(404).send({ error: { code: 'not_found', message: '找不到這個網址' } });
      }
      return reply.sendFile('index.html');
    });
  }

  return app;
}
