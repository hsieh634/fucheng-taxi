import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { userFromToken, type AuthUser } from './auth.js';
import { updateLocation } from './drivers.js';
import { hub } from './hub.js';

export function attachRealtime(httpServer: HttpServer) {
  const io = new Server(httpServer, {
    path: '/socket.io',
    serveClient: false,
    pingInterval: 20000,
    pingTimeout: 20000,
  });

  io.use(async (socket, next) => {
    const user = await userFromToken(socket.handshake.auth?.token);
    if (!user) return next(new Error('unauthorized'));
    socket.data.user = user;
    next();
  });

  io.on('connection', (socket) => {
    const user = socket.data.user as AuthUser;
    socket.join(`u:${user.id}`);
    if (user.role === 'admin') socket.join('admins');

    if (user.role === 'driver') {
      socket.on('location', async (msg: { lat: number; lng: number; heading?: number | null }, ack?: (r: unknown) => void) => {
        try {
          await updateLocation(user.id, Number(msg?.lat), Number(msg?.lng), msg?.heading ?? null);
          ack?.({ ok: true });
        } catch (e: any) {
          ack?.({ ok: false, error: e?.message ?? '定位更新失敗' });
        }
      });
    }
  });

  hub.use({
    toUser(userId, event, payload) {
      io.to(`u:${userId}`).emit(event, payload);
    },
    toAdmins(event, payload) {
      io.to('admins').emit(event, payload);
    },
  });

  return io;
}
