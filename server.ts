import express from 'express';
import path from 'path';
import * as dotenv from 'dotenv';
import { createApp } from './src/app-server.ts';
import {
  assertSafeProductionConfig,
  validateRuntimeEnv,
} from './src/lib/env.ts';
import { emitStructuredLog } from './src/lib/logger.ts';

dotenv.config();

const { env } = validateRuntimeEnv();
assertSafeProductionConfig();
const rawPort = Number.parseInt(process.env.PORT || '', 10);
const PORT =
  Number.isInteger(rawPort) && rawPort > 0 ? rawPort : env.PORT || 3000;
const app = createApp();

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    emitStructuredLog({
      level: 'info',
      component: 'api',
      event: 'server.listening',
      metadata: { port: PORT, nodeEnv: process.env.NODE_ENV || 'development' },
      message: `Hippocampus hardened server listening on http://0.0.0.0:${PORT}`,
    });
  });
}

startServer().catch((error: unknown) => {
  emitStructuredLog({
    level: 'error',
    component: 'api',
    event: 'server.startup_failed',
    metadata: {
      errorType: error instanceof Error ? error.name : typeof error,
    },
    message:
      error instanceof Error
        ? error.message
        : 'Server failed to start with an unknown error.',
  });
  process.exit(1);
});
