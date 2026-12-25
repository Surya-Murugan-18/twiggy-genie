import crypto from 'node:crypto';
import express, { type Express, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { MANDATORY_MCP_TOOLS } from '@twiggy/shared';
import type { McpConfig } from './config.js';
import { CommerceApiClient } from './lib/api-client.js';
import { McpAuthError, verifyBearerHeader } from './lib/jwt.js';
import { createLogger, type Logger } from './lib/logger.js';
import { createTwiggyMcpServer } from './tools/register-tools.js';

export interface CreateMcpAppOptions {
  config: McpConfig;
  logger?: Logger;
}

function sendJsonRpcError(
  res: Response,
  status: number,
  code: number,
  message: string,
): void {
  res.status(status).json({
    jsonrpc: '2.0',
    error: { code, message },
    id: null,
  });
}

function getRequestId(req: Request, res: Response): string {
  const incoming = req.header('x-request-id')?.trim();
  const id =
    incoming && incoming.length <= 128 && /^[a-zA-Z0-9._-]+$/.test(incoming)
      ? incoming
      : `mcp_${crypto.randomUUID()}`;
  res.setHeader('x-request-id', id);
  return id;
}

/**
 * Stateless remote MCP server using official StreamableHTTPServerTransport.
 * Each authenticated POST /mcp creates an isolated McpServer + transport scoped
 * strictly to that request's verified Bearer JWT and cleans up on response close.
 */
export function createMcpApp({ config, logger }: CreateMcpAppOptions): Express {
  const appLogger = logger ?? createLogger(config.logLevel);
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || config.corsOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'Accept',
        'Mcp-Session-Id',
        'Mcp-Protocol-Version',
        'Last-Event-Id',
        'X-Request-Id',
      ],
      exposedHeaders: ['Mcp-Session-Id', 'X-Request-Id'],
      methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'twiggy-mcp-server',
      transport: 'streamable-http',
      endpoint: '/mcp',
      tools: MANDATORY_MCP_TOOLS,
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/mcp', async (req: Request, res: Response) => {
    const requestId = getRequestId(req, res);

    // 1. Strict Bearer JWT authentication (never logs or exposes token)
    let auth;
    try {
      auth = verifyBearerHeader(req.header('authorization'), config);
    } catch (err) {
      const msg = err instanceof McpAuthError ? err.message : 'Unauthorized.';
      appLogger.warn('mcp_auth_rejected', { requestId, reason: msg });
      res.setHeader('WWW-Authenticate', 'Bearer realm="twiggy-mcp"');
      sendJsonRpcError(res, 401, -32001, msg);
      return;
    }

    // 2. Per-request isolated server + stateless Streamable HTTP transport
    const apiClient = new CommerceApiClient({
      apiBaseUrl: config.apiBaseUrl,
      bearerToken: auth.bearerToken,
      timeoutMs: config.requestTimeoutMs,
      requestId,
    });

    const server = createTwiggyMcpServer({
      apiClient,
      logger: appLogger,
      requestId,
    });

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    res.on('close', () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      appLogger.error('mcp_transport_error', {
        requestId,
        errorName: err instanceof Error ? err.name : typeof err,
      });
      if (!res.headersSent) {
        sendJsonRpcError(res, 500, -32603, 'Internal MCP server error.');
      }
    }
  });

  // Stateless Streamable HTTP: authenticate first, then return 405 per MCP spec.
  app.get('/mcp', (req: Request, res: Response) => {
    const requestId = getRequestId(req, res);
    try {
      verifyBearerHeader(req.header('authorization'), config);
    } catch (err) {
      const msg = err instanceof McpAuthError ? err.message : 'Unauthorized.';
      appLogger.warn('mcp_auth_rejected', { requestId, method: 'GET', reason: msg });
      res.setHeader('WWW-Authenticate', 'Bearer realm="twiggy-mcp"');
      sendJsonRpcError(res, 401, -32001, msg);
      return;
    }
    res.setHeader('Allow', 'POST, OPTIONS');
    sendJsonRpcError(res, 405, -32000, 'Method not allowed in stateless Streamable HTTP mode. Use POST /mcp.');
  });

  app.delete('/mcp', (req: Request, res: Response) => {
    const requestId = getRequestId(req, res);
    try {
      verifyBearerHeader(req.header('authorization'), config);
    } catch (err) {
      const msg = err instanceof McpAuthError ? err.message : 'Unauthorized.';
      appLogger.warn('mcp_auth_rejected', { requestId, method: 'DELETE', reason: msg });
      res.setHeader('WWW-Authenticate', 'Bearer realm="twiggy-mcp"');
      sendJsonRpcError(res, 401, -32001, msg);
      return;
    }
    res.setHeader('Allow', 'POST, OPTIONS');
    sendJsonRpcError(res, 405, -32000, 'Method not allowed in stateless Streamable HTTP mode.');
  });

  // Handle malformed JSON bodies safely
  app.use((err: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
    if (
      typeof err === 'object' &&
      err !== null &&
      'type' in err &&
      (err as { type?: string }).type === 'entity.parse.failed'
    ) {
      sendJsonRpcError(res, 400, -32700, 'Parse error: malformed JSON payload.');
      return;
    }
    appLogger.error('mcp_unhandled_error', {
      errorName: err instanceof Error ? err.name : typeof err,
    });
    if (!res.headersSent) {
      sendJsonRpcError(res, 500, -32603, 'Internal MCP server error.');
    }
  });

  return app;
}
