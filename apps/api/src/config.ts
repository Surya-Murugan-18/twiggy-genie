export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  databaseUrl: string;
  jwtSecret: string;
  jwtIssuer: string;
  jwtAudience: string;
  jwtExpiresIn: string;
  bcryptRounds: number;
  corsOrigins: string[];
  etaRoadFactor: number;
  etaAvgSpeedKmh: number;
  orderSimulatorEnabled: boolean;
  orderSimulatorIntervalMs: number;
  apiBaseUrl: string;
  mcpEndpointUrl: string;
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid API_PORT value: "${raw}"`);
  }
  return parsed;
}

function parseBcryptRounds(raw: string | undefined): number {
  if (!raw) return 10;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 4 || parsed > 15) {
    throw new Error(`Invalid BCRYPT_ROUNDS value: "${raw}" (expected 4..15)`);
  }
  return parsed;
}

function parsePositiveFloat(
  raw: string | undefined,
  fallback: number,
  name: string,
): number {
  if (!raw) return fallback;
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${name} value: "${raw}"`);
  }
  return parsed;
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  name: string,
): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${name} value: "${raw}"`);
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnvRaw = env.NODE_ENV ?? 'development';
  const nodeEnv =
    nodeEnvRaw === 'production' || nodeEnvRaw === 'test'
      ? nodeEnvRaw
      : 'development';

  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required');
  }

  const jwtSecret = env.JWT_SECRET?.trim();
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error(
      'JWT_SECRET environment variable is required and must be at least 32 characters',
    );
  }

  const jwtIssuer = env.JWT_ISSUER?.trim() || 'twiggy-genie';
  const jwtAudience = env.JWT_AUDIENCE?.trim() || 'twiggy-genie-clients';
  const jwtExpiresIn = env.JWT_EXPIRES_IN?.trim() || '7d';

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

  const orderSimulatorEnabled =
    env.ORDER_SIMULATOR_ENABLED !== undefined
      ? env.ORDER_SIMULATOR_ENABLED.toLowerCase() === 'true'
      : nodeEnv === 'development';

  return {
    nodeEnv,
    port: parsePort(env.API_PORT, 4000),
    logLevel,
    databaseUrl,
    jwtSecret,
    jwtIssuer,
    jwtAudience,
    jwtExpiresIn,
    bcryptRounds: parseBcryptRounds(env.BCRYPT_ROUNDS),
    corsOrigins,
    etaRoadFactor: parsePositiveFloat(env.ETA_ROAD_FACTOR, 1.3, 'ETA_ROAD_FACTOR'),
    etaAvgSpeedKmh: parsePositiveFloat(env.ETA_AVG_SPEED_KMH, 20, 'ETA_AVG_SPEED_KMH'),
    orderSimulatorEnabled,
    orderSimulatorIntervalMs: parsePositiveInt(
      env.ORDER_SIMULATOR_INTERVAL_MS,
      15_000,
      'ORDER_SIMULATOR_INTERVAL_MS',
    ),
    apiBaseUrl: (
      env.API_BASE_URL?.trim() || `http://127.0.0.1:${parsePort(env.API_PORT, 4000)}`
    ).replace(/\/+$/, ''),
    mcpEndpointUrl:
      env.MCP_ENDPOINT_URL?.trim() || 'http://127.0.0.1:4100/mcp',
  };
}
