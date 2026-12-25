import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { prisma } from '@twiggy/database';
import { loadConfig } from './config.js';
import { createLogger } from './lib/logger.js';
import { createAppWithRuntime } from './app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

async function start(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);

  await prisma.$connect();
  logger.info('database_connected');

  const { app, simulator } = createAppWithRuntime({ config, prisma, logger });
  const server = app.listen(config.port, () => {
    logger.info('api_server_started', {
      port: config.port,
      nodeEnv: config.nodeEnv,
      corsOrigins: config.corsOrigins,
      orderSimulatorEnabled: simulator.isEnabled,
    });
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('api_server_shutting_down', { signal });
    simulator.stopAll();

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    await prisma.$disconnect();
    logger.info('api_server_stopped');
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

start().catch((err) => {
  console.error('Failed to start API server:', err instanceof Error ? err.message : err);
  process.exit(1);
});
