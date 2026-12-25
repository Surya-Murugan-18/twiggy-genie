import type {
  CartDto,
  ConversationSummary,
  Diet,
  DishDto,
  OrderDto,
  RestaurantDto,
  ToolTraceItem,
  UserProfile,
} from '../types';

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') ?? '';

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

export function buildApiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

async function apiFetch<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    token?: string | null;
    body?: unknown;
    signal?: AbortSignal;
    onUnauthorized?: () => void;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(buildApiUrl(path), {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  } catch {
    throw new ApiClientError(
      0,
      'NETWORK_ERROR',
      'Unable to reach the Twiggy Genie server. Check your connection and try again.',
    );
  }

  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (!res.ok) {
    const errObj = (payload as { error?: { code?: string; message?: string } } | null)?.error;
    const code = errObj?.code ?? 'REQUEST_FAILED';
    const message = errObj?.message ?? `Request failed with status ${res.status}.`;
    if (res.status === 401 && options.onUnauthorized) {
      options.onUnauthorized();
    }
    throw new ApiClientError(res.status, code, message);
  }

  return payload as T;
}

export const authApi = {
  signup(data: {
    name: string;
    email: string;
    password: string;
    city: string;
    deliveryAddress: string;
    diet: Diet;
    allergens: string[];
    defaultBudget?: number | null;
  }) {
    return apiFetch<{ token: string; user: UserProfile }>('/api/auth/signup', {
      method: 'POST',
      body: data,
    });
  },
  login(data: { email: string; password: string }) {
    return apiFetch<{ token: string; user: UserProfile }>('/api/auth/login', {
      method: 'POST',
      body: data,
    });
  },
  me(token: string, onUnauthorized?: () => void) {
    return apiFetch<{ user: UserProfile }>('/api/auth/me', { token, onUnauthorized });
  },
};

export const profileApi = {
  get(token: string, onUnauthorized?: () => void) {
    return apiFetch<{ user: UserProfile }>('/api/profile', { token, onUnauthorized });
  },
  update(
    token: string,
    data: Partial<{
      name: string;
      deliveryAddress: string;
      city: string;
      diet: Diet;
      allergens: string[];
      defaultBudget: number | null;
    }>,
    onUnauthorized?: () => void,
  ) {
    return apiFetch<{ user: UserProfile }>('/api/profile', {
      method: 'PATCH',
      token,
      body: data,
      onUnauthorized,
    });
  },
};

export const restaurantsApi = {
  list(
    token: string,
    params: {
      q?: string;
      city?: string;
      cuisine?: string;
      vegetarian?: boolean;
      maxPrice?: number;
      minRating?: number;
      maxEta?: number;
      isOpen?: boolean;
      sortBy?: 'rating' | 'eta' | 'price' | 'distance';
    },
    onUnauthorized?: () => void,
  ) {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.city) qs.set('city', params.city);
    if (params.cuisine) qs.set('cuisine', params.cuisine);
    if (params.vegetarian) qs.set('vegetarian', 'true');
    if (params.maxPrice) qs.set('maxPrice', String(params.maxPrice));
    if (params.minRating) qs.set('minRating', String(params.minRating));
    if (params.maxEta) qs.set('maxEta', String(params.maxEta));
    if (params.isOpen !== undefined) qs.set('isOpen', String(params.isOpen));
    if (params.sortBy) qs.set('sortBy', params.sortBy);
    qs.set('limit', '30');
    return apiFetch<{ city: string; total: number; restaurants: RestaurantDto[] }>(
      `/api/restaurants?${qs.toString()}`,
      { token, onUnauthorized },
    );
  },
  menu(token: string, restaurantId: string, onUnauthorized?: () => void) {
    return apiFetch<{ restaurant: RestaurantDto; dishes: DishDto[] }>(
      `/api/restaurants/${encodeURIComponent(restaurantId)}/menu`,
      { token, onUnauthorized },
    );
  },
};

export const cartApi = {
  get(token: string, onUnauthorized?: () => void) {
    return apiFetch<{ cart: CartDto }>('/api/cart', { token, onUnauthorized });
  },
  addItem(
    token: string,
    data: { dishId: string; quantity?: number; mode?: 'increment' | 'set'; replaceCart?: boolean },
    onUnauthorized?: () => void,
  ) {
    return apiFetch<{ cart: CartDto; confirmation_invalidated: boolean }>('/api/cart/items', {
      method: 'POST',
      token,
      body: data,
      onUnauthorized,
    });
  },
  updateItem(token: string, itemId: string, quantity: number, onUnauthorized?: () => void) {
    return apiFetch<{ cart: CartDto; confirmation_invalidated: boolean }>(
      `/api/cart/items/${encodeURIComponent(itemId)}`,
      { method: 'PATCH', token, body: { quantity }, onUnauthorized },
    );
  },
  removeItem(token: string, itemId: string, onUnauthorized?: () => void) {
    return apiFetch<{ cart: CartDto; confirmation_invalidated: boolean }>(
      `/api/cart/items/${encodeURIComponent(itemId)}`,
      { method: 'DELETE', token, onUnauthorized },
    );
  },
  clear(token: string, onUnauthorized?: () => void) {
    return apiFetch<{ cart: CartDto; confirmation_invalidated: boolean }>('/api/cart', {
      method: 'DELETE',
      token,
      onUnauthorized,
    });
  },
};

export const ordersApi = {
  list(token: string, onUnauthorized?: () => void) {
    return apiFetch<{ orders: OrderDto[] }>('/api/orders', { token, onUnauthorized });
  },
  get(token: string, orderId: string, onUnauthorized?: () => void) {
    return apiFetch<{ order: OrderDto }>(`/api/orders/${encodeURIComponent(orderId)}`, {
      token,
      onUnauthorized,
    });
  },
  cancel(token: string, orderId: string, reason?: string, onUnauthorized?: () => void) {
    return apiFetch<{ order: OrderDto }>(
      `/api/orders/${encodeURIComponent(orderId)}/cancel`,
      { method: 'POST', token, body: reason ? { reason } : {}, onUnauthorized },
    );
  },
  advance(token: string, orderId: string, onUnauthorized?: () => void) {
    return apiFetch<{ order: OrderDto }>(
      `/api/orders/${encodeURIComponent(orderId)}/advance`,
      { method: 'POST', token, onUnauthorized },
    );
  },
};

export interface PersistedConversationMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls: Array<{
    callId: string;
    tool: string;
    ok: boolean;
    durationMs: number;
    summary: string;
    errorCode?: string;
  }> | null;
  metadata: {
    state?: {
      phase: string;
      pending_preview?: unknown;
      last_order_id?: string | null;
    };
  } | null;
  created_at: string;
}

export const conversationsApi = {
  list(token: string, onUnauthorized?: () => void) {
    return apiFetch<{ conversations: ConversationSummary[] }>('/api/conversations', {
      token,
      onUnauthorized,
    });
  },
  create(token: string, title?: string, onUnauthorized?: () => void) {
    return apiFetch<{ conversation: ConversationSummary }>('/api/conversations', {
      method: 'POST',
      token,
      body: title ? { title } : {},
      onUnauthorized,
    });
  },
  get(token: string, id: string, onUnauthorized?: () => void) {
    return apiFetch<{
      conversation: ConversationSummary & { messages: PersistedConversationMessage[] };
    }>(`/api/conversations/${encodeURIComponent(id)}`, { token, onUnauthorized });
  },
};

export function mapPersistedToolCalls(
  raw: PersistedConversationMessage['tool_calls'],
): ToolTraceItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((t) => ({
    callId: t.callId,
    tool: t.tool,
    status: t.ok ? 'ok' : 'error',
    durationMs: t.durationMs,
    summary: t.summary,
    ...(t.errorCode ? { errorCode: t.errorCode } : {}),
  }));
}
