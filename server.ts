import * as dotenv from 'dotenv';
import { createApp, resolveProductionDistPath } from './src/app-server.ts';
import {
  assertSafeProductionConfig,
  hasExplicitDatabaseConfig,
  validateRuntimeEnv,
} from './src/lib/env.ts';
import { ensureSeedData } from './src/db/queries.ts';
import { emitStructuredLog } from './src/lib/logger.ts';

dotenv.config();

const { env } = validateRuntimeEnv();
assertSafeProductionConfig();
const rawPort = Number.parseInt(process.env.PORT || '', 10);
const PORT =
  Number.isInteger(rawPort) && rawPort > 0 ? rawPort : env.PORT || 3000;
const app = createApp();

async function bootstrapDemoSeed() {
  if (process.env.NODE_ENV === 'production' && !hasExplicitDatabaseConfig()) {
    return;
  }
  try {
    await ensureSeedData();
    emitStructuredLog({
      level: 'info',
      component: 'db',
      event: 'startup.seed_ready',
      message:
        'Verified idempotent demo seed data (runs only when tables are empty).',
    });
  } catch (error: unknown) {
    emitStructuredLog({
      level: 'warn',
      component: 'db',
      event: 'startup.seed_deferred',
      metadata: {
        errorType: error instanceof Error ? error.name : typeof error,
      },
      message:
        'Startup seed check deferred because the database is warming up; requests will retry automatically.',
    });
  }
}

async function startServer() {
  await bootstrapDemoSeed();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = resolveProductionDistPath();
    if (distPath) {
      emitStructuredLog({
        level: 'info',
        component: 'api',
        event: 'server.static_ready',
        metadata: { distPath },
        message: `Serving production SPA bundle from ${distPath}`,
      });
    } else {
      emitStructuredLog({
        level: 'error',
        component: 'api',
        event: 'server.static_missing',
        metadata: { cwd: process.cwd() },
        message:
          'Production static bundle dist/index.html was not found. Ensure `npm run build` ran before starting the server.',
      });
    }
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
