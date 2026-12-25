import { Prisma, type PrismaClient } from '@twiggy/database';
import { ERROR_CODES } from '@twiggy/shared';
import {
  GenieAgentOrchestrator,
  createInitialConversationState,
  toPublicState,
  type AgentActionInput,
  type AgentHistoryMessage,
  type AgentStreamEvent,
  type ConversationState,
} from '@twiggy/agent';
import { AppError } from '../../lib/errors.js';

interface StoredMessageMetadata {
  agentState?: ConversationState;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  latencyMs?: number;
}

function stripServerStateFromMetadata(meta: unknown): Record<string, unknown> | null {
  if (!meta || typeof meta !== 'object') return null;
  const obj = meta as StoredMessageMetadata;
  return {
    ...(obj.agentState ? { state: toPublicState(obj.agentState) } : {}),
    ...(obj.usage ? { usage: obj.usage } : {}),
    ...(obj.latencyMs !== undefined ? { latencyMs: obj.latencyMs } : {}),
  };
}

export class ChatService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly orchestrator: GenieAgentOrchestrator,
  ) {}

  async listConversations(userId: string) {
    const rows = await this.prisma.conversation.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        title: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return {
      conversations: rows.map((r) => ({
        id: r.id,
        title: r.title,
        created_at: r.createdAt.toISOString(),
        updated_at: r.updatedAt.toISOString(),
      })),
    };
  }

  async createConversation(userId: string, title = 'New Order Chat') {
    const row = await this.prisma.conversation.create({
      data: { userId, title: title.slice(0, 120) },
    });
    return {
      id: row.id,
      title: row.title,
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    };
  }

  async getConversation(userId: string, conversationId: string) {
    const conv = await this.prisma.conversation.findFirst({
      where: { id: conversationId, userId },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!conv) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Conversation not found.');
    }

    return {
      id: conv.id,
      title: conv.title,
      created_at: conv.createdAt.toISOString(),
      updated_at: conv.updatedAt.toISOString(),
      messages: conv.messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        tool_calls: m.toolCalls,
        metadata: stripServerStateFromMetadata(m.metadata),
        created_at: m.createdAt.toISOString(),
      })),
    };
  }

  async handleChatTurn(
    input: {
      userId: string;
      bearerToken: string;
      conversationId?: string;
      message: string;
      action?: AgentActionInput;
      signal?: AbortSignal;
    },
    emit: (event: AgentStreamEvent) => void,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: input.userId },
      select: {
        id: true,
        name: true,
        city: true,
        diet: true,
        allergens: true,
        defaultBudget: true,
      },
    });
    if (!user) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'User not found.');
    }

    let conversationId = input.conversationId;
    if (conversationId) {
      const existing = await this.prisma.conversation.findFirst({
        where: { id: conversationId, userId: user.id },
        select: { id: true },
      });
      if (!existing) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Conversation not found.');
      }
    } else {
      const created = await this.createConversation(
        user.id,
        input.message.trim().slice(0, 60) || 'New Order Chat',
      );
      conversationId = created.id;
    }

    // Fetch recent messages in reverse-chronological order so long chats stay compact
    // without dropping recent context or safety state.
    const recentDesc = await this.prisma.message.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'desc' },
      take: 16,
    });
    const previousMessages = recentDesc.reverse();

    const history: AgentHistoryMessage[] = previousMessages
      .filter((m): m is typeof m & { role: 'user' | 'assistant' } =>
        m.role === 'user' || m.role === 'assistant',
      )
      .map((m) => ({ role: m.role, content: m.content }));

    // Restore server-side agent state from the most recent assistant message metadata.
    let latestState: ConversationState = createInitialConversationState();
    for (let i = previousMessages.length - 1; i >= 0; i--) {
      const meta = previousMessages[i]?.metadata as StoredMessageMetadata | null;
      if (meta?.agentState) {
        latestState = meta.agentState;
        break;
      }
    }

    // Persist user message before running turn.
    await this.prisma.message.create({
      data: {
        conversationId,
        role: 'user',
        content: input.message,
      },
    });

    const result = await this.orchestrator.runTurn(
      {
        conversationId,
        bearerToken: input.bearerToken,
        profile: {
          userId: user.id,
          name: user.name,
          city: user.city,
          diet: user.diet,
          allergens: [...user.allergens],
          defaultBudget: user.defaultBudget,
        },
        state: latestState,
        history,
        userMessage: input.message,
        action: input.action,
        signal: input.signal,
      },
      emit,
    );

    await this.prisma.$transaction([
      this.prisma.message.create({
        data: {
          conversationId,
          role: 'assistant',
          content: result.assistantMessage,
          toolCalls: result.toolTraces as unknown as Prisma.InputJsonValue,
          metadata: {
            agentState: result.state,
            usage: result.usage,
            latencyMs: result.latencyMs,
          } as unknown as Prisma.InputJsonValue,
        },
      }),
      this.prisma.conversation.update({
        where: { id: conversationId },
        data: { updatedAt: new Date() },
      }),
    ]);

    return result;
  }
}
