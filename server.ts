import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { Server as SocketIOServer } from 'socket.io';
import { createServer as createViteServer } from 'vite';
import { initDatabase } from './server/db.ts';
import { createApiRouter } from './server/routes.ts';
import { getUserFromToken } from './server/services/authService.ts';
import { bindExplorerSocket, ensureExplorerIndexLoaded } from './server/services/explorerService.ts';
import { bindNotificationSocket, startNotificationKafkaListener } from './server/services/notificationService.ts';
import { startBullMQSchedulerWorker } from './server/services/schedulingService.ts';
import { bindTransferSocket } from './server/services/transferService.ts';

async function bootstrapServer() {
  initDatabase();
  ensureExplorerIndexLoaded();
  startNotificationKafkaListener();
  startBullMQSchedulerWorker();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST'],
    },
  });

  bindExplorerSocket(io);
  bindNotificationSocket(io);
  bindTransferSocket(io);

  io.on('connection', (socket) => {
    const token = typeof socket.handshake.auth?.token === 'string' ? socket.handshake.auth.token : '';
    const user = getUserFromToken(token);
    if (user) {
      socket.join(`user:${user.id}`);
      if (user.role === 'admin') {
        socket.join('role:admin');
      }
    }

    socket.on('auth:identify', (newToken: string) => {
      const authed = getUserFromToken(newToken);
      if (authed) {
        socket.join(`user:${authed.id}`);
        if (authed.role === 'admin') {
          socket.join('role:admin');
        }
      }
    });
  });

  app.use('/api', createApiRouter());

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (isProd && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT || 3000);
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`FloatLink server running on http://0.0.0.0:${port}`);
  });
}

bootstrapServer().catch((err) => {
  console.error('Failed to start FloatLink server:', err);
  process.exit(1);
});
