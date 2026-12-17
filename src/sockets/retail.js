import { Server } from 'socket.io';
import { readSession,socketToken,STAFF } from '../auth.js';
import { ADMIN_APP_ORIGIN, ADMIN_SESSION_ISSUER } from '../services/admin-native-session.js';

export function attachLive(app,server,config) {
  const allowedOrigins = [...config.origins, ...(config.nativeOrigins || []), ADMIN_APP_ORIGIN];
  const io = new Server(server,{
    allowRequest:(req,callback) => callback(null,!req.headers.origin || allowedOrigins.includes(req.headers.origin)),
    cors: { origin: allowedOrigins, credentials: true },
  });
  app.set('io',io);
  // Public kiosk subscribers receive cache invalidation signals only.
  io.of('/showroom');
  io.use(async (socket,next) => {
    try {
      const headers = socket.request.headers;
      const native = headers.origin === ADMIN_APP_ORIGIN;
      const token = native ? socket.handshake.auth?.token : socketToken(headers);
      const result = await readSession(typeof token === 'string' && token.length <= 2048 ? token : null,config,native ? ADMIN_SESSION_ISSUER : undefined);
      if (!result || !STAFF.includes(result.user.role)) return next(new Error('Staff authentication required.'));
      socket.data.identity = { id:result.user.id,role:result.user.role,sessionId:result.session.sessionId,expiry:+result.session.expiresAt };
      next();
    } catch {
      next(new Error('Sign in again.'));
    }
  });
  io.on('connection',socket => {
    const { id,role,sessionId,expiry } = socket.data.identity;
    socket.join(['role:' + role,'user:' + id,'session:' + sessionId]);
    let timer;
    const scheduleExpiry = () => {
      const remaining = Math.max(0, expiry - Date.now());
      if (remaining === 0) {
        socket.disconnect(true);
        return;
      }
      timer = setTimeout(scheduleExpiry, Math.min(remaining, 2147483647));
    };
    scheduleExpiry();
    socket.on('disconnect',() => clearTimeout(timer));
  });
  return io;
}
