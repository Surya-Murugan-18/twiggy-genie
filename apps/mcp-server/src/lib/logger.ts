const REDACTED_KEYS = new Set([
  'authorization',
  'bearertoken',
  'bearer_token',
  'password',
  'passwordhash',
  'password_hash',
  'token',
  'accesstoken',
  'access_token',
  'jwtsecret',
  'jwt_secret',
  'secret',
  'apikey',
  'api_key',
  'llmapikey',
  'llm_api_key',
  'databaseurl',
  'database_url',
  'deliveryaddress',
  'delivery_address',
  'confirmationid',
  'confirmation_id',
  'highvalueapprovaltoken',
  'high_value_approval_token',
  'cookie',
  'set-cookie',
]);

const LEVEL_RANK = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
} as const;

export type LogLevel = keyof typeof LEVEL_RANK;

export function redactSensitive(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[MAX_DEPTH]';
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitive(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(key.toLowerCase())) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSensitive(val, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export interface Logger {
  debug: (msg: string, meta?: Record<string, unknown>) => void;
  info: (msg: string, meta?: Record<string, unknown>) => void;
  warn: (msg: string, meta?: Record<string, unknown>) => void;
  error: (msg: string, meta?: Record<string, unknown>) => void;
}

export function createLogger(minLevel: LogLevel = 'info'): Logger {
  const write = (
    level: LogLevel,
    msg: string,
    meta?: Record<string, unknown>,
  ): void => {
    if (LEVEL_RANK[level] < LEVEL_RANK[minLevel]) return;
    const entry = {
      timestamp: new Date().toISOString(),
      service: 'twiggy-mcp-server',
      level,
      msg,
      ...(meta ? (redactSensitive(meta) as Record<string, unknown>) : {}),
    };
    const line = JSON.stringify(entry);
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  };

  return {
    debug: (msg, meta) => write('debug', msg, meta),
    info: (msg, meta) => write('info', msg, meta),
    warn: (msg, meta) => write('warn', msg, meta),
    error: (msg, meta) => write('error', msg, meta),
  };
}
