import { buildApiUrl } from './api';

export interface ParsedSseEvent {
  event: string;
  data: Record<string, unknown>;
}

/**
 * Streams Server-Sent Events via fetch() so the Bearer JWT stays strictly in
 * the Authorization header (never exposed in URL query strings or browser logs).
 * Handles partial network chunks, clean aborts, and HTTP auth/error states.
 */
export async function streamSse(
  path: string,
  options: {
    method?: 'GET' | 'POST';
    token: string;
    body?: unknown;
    signal: AbortSignal;
    onEvent: (event: ParsedSseEvent) => void;
    onUnauthorized?: () => void;
  },
): Promise<void> {
  const headers: Record<string, string> = {
    Accept: 'text/event-stream',
    Authorization: `Bearer ${options.token}`,
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(buildApiUrl(path), {
    method: options.method ?? 'POST',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });

  if (!res.ok) {
    if (res.status === 401 && options.onUnauthorized) {
      options.onUnauthorized();
    }
    let message = `Stream request failed (HTTP ${res.status}).`;
    try {
      const json = (await res.json()) as { error?: { message?: string } };
      if (json.error?.message) message = json.error.message;
    } catch {
      // keep default
    }
    throw new Error(message);
  }

  if (!res.body) {
    throw new Error('Streaming response body is unavailable.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const processBlock = (block: string) => {
    const trimmed = block.trim();
    if (!trimmed) return;
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');
    try {
      const parsed = JSON.parse(rawData) as Record<string, unknown>;
      options.onEvent({ event: eventName, data: parsed });
    } catch {
      // Skip malformed chunk safely
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? '';
      for (const part of parts) {
        processBlock(part);
      }
    }
    if (buffer.trim()) {
      processBlock(buffer);
    }
  } finally {
    reader.releaseLock();
  }
}
