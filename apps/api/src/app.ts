import express, { type Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import type { PrismaClient } from '@twiggy/database';
import type { AppConfig } from './config.js';
import { createLogger, type Logger } from './lib/logger.js';
import { requestIdMiddleware } from './middleware/request-id.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { createErrorHandler, notFoundHandler } from './middleware/error-handler.js';
import { createHealthRouter } from './modules/health/health.routes.js';
import { AuthService } from './modules/auth/auth.service.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { ProfileService } from './modules/profile/profile.service.js';
import { createProfileRouter } from './modules/profile/profile.routes.js';
import { EvalAuthService } from './modules/eval-auth/eval-auth.service.js';
import { createEvalAuthRouter } from './modules/eval-auth/eval-auth.routes.js';
import { RestaurantsService } from './modules/restaurants/restaurants.service.js';
import { createRestaurantsRouter } from './modules/restaurants/restaurants.routes.js';
import { CartService } from './modules/cart/cart.service.js';
import { createCartRouter } from './modules/cart/cart.routes.js';
import {
  GenieAgentOrchestrator,
  LlmNotConfiguredError,
  createLlmProviderFromEnv,
  type LlmProvider,
} from '@twiggy/agent';
import { OrderEventBus } from './modules/orders/order-events.js';
import { OrderStatusSimulator } from './modules/orders/order.simulator.js';
import { OrdersService } from './modules/orders/orders.service.js';
import { createOrdersRouter } from './modules/orders/orders.routes.js';
import { ChatService } from './modules/chat/chat.service.js';
import {
  createChatRouter,
  createConversationsRouter,
} from './modules/chat/chat.routes.js';

export interface CreateAppOptions {
  config: AppConfig;
  prisma: PrismaClient;
  logger?: Logger;
  llmProvider?: LlmProvider | null;
  mcpEndpointUrl?: string;
}

export interface AppInstance {
  app: Express;
  simulator: OrderStatusSimulator;
  eventBus: OrderEventBus;
}

export function createApp({ config, prisma, logger }: CreateAppOptions): Express {
  return createAppWithRuntime({ config, prisma, logger }).app;
}

export function createAppWithRuntime({
  config,
  prisma,
  logger,
  llmProvider,
  mcpEndpointUrl,
}: CreateAppOptions): AppInstance {
  const appLogger = logger ?? createLogger(config.logLevel);
  const app = express();

  app.disable('x-powered-by');
  app.use(requestIdMiddleware);
  app.use(helmet());
  app.use(
    cors({
      origin: (origin, callback) => {
        // Allow server-to-server / curl / Supertest requests with no Origin header.
        if (!origin) {
          callback(null, true);
          return;
        }
        if (config.corsOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
      methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  // Structured request completion log (redacts sensitive fields automatically).
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      appLogger.info('http_request', {
        requestId: req.requestId,
        method: req.method,
        path: req.path,
        statusCode: res.statusCode,
        durationMs: Date.now() - start,
      });
    });
    next();
  });

  const etaConfig = {
    roadFactor: config.etaRoadFactor,
    avgSpeedKmh: config.etaAvgSpeedKmh,
  };
  const eventBus = new OrderEventBus();
  const simulator = new OrderStatusSimulator(prisma, eventBus, {
    enabled: config.orderSimulatorEnabled,
    intervalMs: config.orderSimulatorIntervalMs,
  });

  let resolvedLlm: LlmProvider | null = llmProvider ?? null;
  if (llmProvider === undefined) {
    try {
      resolvedLlm = createLlmProviderFromEnv();
    } catch (err) {
      if (err instanceof LlmNotConfiguredError) {
        appLogger.warn('llm_not_configured', { message: err.message });
      }
      resolvedLlm = null;
    }
  }

  const orchestrator = new GenieAgentOrchestrator({
    mcpEndpointUrl: mcpEndpointUrl ?? config.mcpEndpointUrl,
    apiBaseUrl: config.apiBaseUrl,
    llmProvider: resolvedLlm,
  });

  const requireAuth = createAuthMiddleware(config, prisma);
  const authService = new AuthService(prisma, config);
  const profileService = new ProfileService(prisma);
  const evalAuthService = new EvalAuthService(prisma, config);
  const restaurantsService = new RestaurantsService(prisma, etaConfig);
  const cartService = new CartService(prisma, etaConfig);
  const ordersService = new OrdersService(prisma, etaConfig, eventBus, simulator);
  const chatService = new ChatService(prisma, orchestrator);

  app.use('/health', createHealthRouter(prisma));
  app.use('/api/auth', createAuthRouter(authService, requireAuth));
  app.use('/api/profile', createProfileRouter(profileService, requireAuth));
  app.use('/api/eval', createEvalAuthRouter(evalAuthService));
  app.use('/api/restaurants', createRestaurantsRouter(restaurantsService, requireAuth));
  app.use('/api/cart', createCartRouter(cartService, requireAuth));
  app.use('/api/orders', createOrdersRouter(ordersService, eventBus, requireAuth));
  app.use('/api/conversations', createConversationsRouter(chatService, requireAuth));
  app.use('/api/chat', createChatRouter(chatService, requireAuth));

  app.use(notFoundHandler);
  app.use(createErrorHandler(appLogger));

  return { app, simulator, eventBus };
}
