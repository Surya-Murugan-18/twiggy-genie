export interface McpConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  apiBaseUrl: string;
  jwtSecret: string;
  jwtIssuer: string;
  jwtAudience: string;
  corsOrigins: string[];
  requestTimeoutMs: number;
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid MCP_PORT value: "${raw}"`);
  }
  return parsed;
}

function parseTimeout(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 500 || parsed > 120_000) {
    throw new Error(`Invalid MCP_API_TIMEOUT_MS value: "${raw}"`);
  }
  return parsed;
}

export function loadMcpConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  const nodeEnvRaw = env.NODE_ENV ?? 'development';
  const nodeEnv =
    nodeEnvRaw === 'production' || nodeEnvRaw === 'test'
      ? nodeEnvRaw
      : 'development';

  const jwtSecret = env.JWT_SECRET?.trim();
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error(
      'JWT_SECRET environment variable is required and must be at least 32 characters',
    );
  }

  const apiBaseUrl = (env.API_BASE_URL?.trim() || 'http://localhost:4000').replace(
    /\/+$/,
    '',
  );

  const logLevelRaw = env.LOG_LEVEL ?? 'info';
  const logLevel =
    logLevelRaw === 'debug' ||
    logLevelRaw === 'warn' ||
    logLevelRaw === 'error'
      ? logLevelRaw
      : 'info';

  const corsOrigins = (env.CORS_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  return {
    nodeEnv,
    port: parsePort(env.MCP_PORT, 4100),
    logLevel,
    apiBaseUrl,
    jwtSecret,
    jwtIssuer: env.JWT_ISSUER?.trim() || 'twiggy-genie',
    jwtAudience: env.JWT_AUDIENCE?.trim() || 'twiggy-genie-clients',
    corsOrigins,
    requestTimeoutMs: parseTimeout(env.MCP_API_TIMEOUT_MS, 15_000),
  };
}
