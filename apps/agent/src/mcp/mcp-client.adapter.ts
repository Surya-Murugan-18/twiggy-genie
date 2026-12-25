import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { LlmToolDefinition } from '../llm/types.js';

export class McpUnavailableError extends Error {
  public readonly code = 'MCP_UNAVAILABLE';
  constructor(message: string) {
    super(message);
    this.name = 'McpUnavailableError';
  }
}

export interface McpToolExecutionResult {
  ok: boolean;
  text: string;
  structuredContent: Record<string, unknown> | null;
  errorCode?: string;
}

export interface McpClientSession {
  listTools(): Promise<LlmToolDefinition[]>;
  callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<McpToolExecutionResult>;
  close(): Promise<void>;
}

export type McpSessionFactory = (
  mcpEndpointUrl: string,
  bearerToken: string,
) => Promise<McpClientSession>;

/**
 * Connects to the REAL remote Twiggy MCP server over Streamable HTTP
 * using the official @modelcontextprotocol/sdk Client + StreamableHTTPClientTransport.
 */
export async function connectRemoteMcpSession(
  mcpEndpointUrl: string,
  bearerToken: string,
): Promise<McpClientSession> {
  const transport = new StreamableHTTPClientTransport(new URL(mcpEndpointUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${bearerToken}`,
      },
    },
  });

  const client = new Client({
    name: 'twiggy-genie-agent',
    version: '1.0.0',
  });

  try {
    await client.connect(transport);
  } catch (err) {
    throw new McpUnavailableError(
      `Unable to connect to MCP server at ${mcpEndpointUrl}: ${err instanceof Error ? err.message : 'connection failed'}`,
    );
  }

  return {
    async listTools(): Promise<LlmToolDefinition[]> {
      const { tools } = await client.listTools();
      return tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? '',
        parameters: (tool.inputSchema ?? { type: 'object', properties: {} }) as Record<
          string,
          unknown
        >,
      }));
    },

    async callTool(
      name: string,
      args: Record<string, unknown>,
    ): Promise<McpToolExecutionResult> {
      try {
        const res = await client.callTool({ name, arguments: args });
        const contentList = Array.isArray(res.content) ? res.content : [];
        const text = contentList
          .filter(
            (item): item is { type: 'text'; text: string } =>
              typeof item === 'object' &&
              item !== null &&
              (item as { type?: string }).type === 'text' &&
              typeof (item as { text?: string }).text === 'string',
          )
          .map((item) => item.text)
          .join('\n');

        const isError = Boolean(res.isError);
        const structuredContent =
          !isError &&
          res.structuredContent &&
          typeof res.structuredContent === 'object'
            ? (res.structuredContent as Record<string, unknown>)
            : null;

        let errorCode: string | undefined;
        if (isError) {
          const match = /^\[([A-Z0-9_]+)\]/.exec(text.trim());
          errorCode = match?.[1] ?? 'TOOL_ERROR';
        }

        return {
          ok: !isError,
          text,
          structuredContent,
          ...(errorCode ? { errorCode } : {}),
        };
      } catch (err) {
        return {
          ok: false,
          text: `[MCP_UNAVAILABLE] ${err instanceof Error ? err.message : 'MCP tool call failed.'}`,
          structuredContent: null,
          errorCode: 'MCP_UNAVAILABLE',
        };
      }
    },

    async close(): Promise<void> {
      try {
        await client.close();
      } catch {
        // ignore close errors
      }
    },
  };
}
