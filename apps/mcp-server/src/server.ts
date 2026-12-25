import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { loadMcpConfig } from './config.js';
import { createLogger } from './lib/logger.js';
import { createMcpApp } from './app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function start(): void {
  const config = loadMcpConfig();
  const logger = createLogger(config.logLevel);
  const app = createMcpApp({ config, logger });

  const server = app.listen(config.port, () => {
    logger.info('mcp_server_started', {
      port: config.port,
      endpoint: '/mcp',
      apiBaseUrl: config.apiBaseUrl,
      nodeEnv: config.nodeEnv,
      transport: 'streamable-http',
    });
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('mcp_server_shutting_down', { signal });
    server.close(() => {
      logger.info('mcp_server_stopped');
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

try {
  start();
} catch (err) {
  console.error('Failed to start MCP server:', err instanceof Error ? err.message : err);
  process.exit(1);
}
