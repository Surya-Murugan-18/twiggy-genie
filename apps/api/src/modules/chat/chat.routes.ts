import { Router, type RequestHandler } from 'express';
import { ERROR_CODES } from '@twiggy/shared';
import { z } from '@twiggy/validation';
import { AppError } from '../../lib/errors.js';
import { validateBody } from '../../middleware/validate.js';
import type { ChatService } from './chat.service.js';

const createConversationSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

const chatStreamRequestSchema = z
  .object({
    conversationId: z.string().trim().min(1).optional(),
    message: z.string().trim().min(1).max(2000),
    action: z
      .discriminatedUnion('type', [
        z.object({ type: z.literal('APPROVE_ORDER') }).strict(),
        z
          .object({
            type: z.literal('APPROVE_HIGH_VALUE'),
            highValueApprovalToken: z.string().trim().min(1).optional(),
          })
          .strict(),
        z.object({ type: z.literal('CANCEL_APPROVAL') }).strict(),
      ])
      .optional(),
  })
  .strict();

function extractBearerToken(header: string | undefined): string {
  const match = header ? /^Bearer\s+(.+)$/i.exec(header.trim()) : null;
  if (!match || !match[1]) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Missing Bearer token.');
  }
  return match[1].trim();
}

export function createConversationsRouter(
  chatService: ChatService,
  requireAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/', async (req, res) => {
    const result = await chatService.listConversations(req.auth!.userId);
    res.status(200).json(result);
  });

  router.post('/', validateBody(createConversationSchema), async (req, res) => {
    const conversation = await chatService.createConversation(
      req.auth!.userId,
      req.body.title,
    );
    res.status(201).json({ conversation });
  });

  router.get('/:id', async (req, res) => {
    const id = String(req.params.id ?? '');
    const conversation = await chatService.getConversation(req.auth!.userId, id);
    res.status(200).json({ conversation });
  });

  return router;
}

export function createChatRouter(
  chatService: ChatService,
  requireAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);

  router.post(
    '/stream',
    validateBody(chatStreamRequestSchema),
    async (req, res) => {
      const bearerToken = extractBearerToken(req.header('authorization'));
      const controller = new AbortController();
      let clientClosed = false;

      res.on('close', () => {
        if (!res.writableEnded) {
          clientClosed = true;
          controller.abort();
        }
      });

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const sendEvent = (event: { event: string; data: unknown }) => {
        if (clientClosed || res.writableEnded) return;
        res.write(`event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`);
      };

      try {
        await chatService.handleChatTurn(
          {
            userId: req.auth!.userId,
            bearerToken,
            conversationId: req.body.conversationId,
            message: req.body.message,
            action: req.body.action,
            signal: controller.signal,
          },
          sendEvent,
        );
      } catch (err) {
        if (err instanceof AppError) {
          sendEvent({
            event: 'error',
            data: { code: err.code, message: err.message },
          });
        } else {
          sendEvent({
            event: 'error',
            data: {
              code: ERROR_CODES.INTERNAL_ERROR,
              message: 'Chat stream failed safely.',
            },
          });
        }
      } finally {
        if (!res.writableEnded) {
          res.end();
        }
      }
    },
  );

  return router;
}
