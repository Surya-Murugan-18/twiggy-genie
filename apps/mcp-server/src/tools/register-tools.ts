import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  ERROR_CODES,
  MANDATORY_MCP_TOOLS,
  normalizeAllergens,
} from '@twiggy/shared';
import {
  UNTRUSTED_DATA_NOTICE,
  addToCartInputShape,
  addToCartOutputShape,
  cancelOrderInputShape,
  cancelOrderOutputShape,
  getMenuInputShape,
  getMenuOutputShape,
  placeOrderInputShape,
  placeOrderOutputShape,
  previewOrderInputShape,
  previewOrderOutputShape,
  searchRestaurantsInputShape,
  searchRestaurantsOutputShape,
  trackOrderInputShape,
  trackOrderOutputShape,
  viewCartInputShape,
  viewCartOutputShape,
} from '@twiggy/validation';
import { CommerceApiClient, CommerceApiError } from '../lib/api-client.js';
import type { Logger } from '../lib/logger.js';

interface CartApiResponse {
  cart: {
    id: string;
    version: number;
    restaurant: {
      id: string;
      name: string;
      city: string;
      is_open: boolean;
      orderable: boolean;
    } | null;
    items: Array<{
      id: string;
      dish_id: string;
      name: string;
      veg_type: 'veg' | 'egg' | 'nonveg';
      jain_friendly: boolean;
      spice_level: number;
      allergens: string[];
      unit_price: number;
      quantity: number;
      line_total: number;
      prep_minutes: number;
    }>;
    item_count: number;
    subtotal: number;
    delivery_fee: number;
    total: number;
    distance_km: number | null;
    preparation_minutes: number | null;
    travel_minutes: number | null;
    estimated_eta_minutes: number | null;
    requires_high_value_approval: boolean;
    budget: {
      default_budget: number | null;
      within_budget: boolean;
    };
  };
  confirmation_invalidated?: boolean;
}

interface OrderApiDto {
  order_id: string;
  status: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  previous_status?: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  restaurant_id: string;
  restaurant_name: string;
  items: Array<{
    dish_id: string;
    name: string;
    veg_type: 'veg' | 'egg' | 'nonveg';
    allergens: string[];
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number;
  delivery_address: string;
  cancellation_reason: string | null;
  cancelled_at: string | null;
  delivered_at: string | null;
  timeline: Array<{
    status: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
    note: string;
    timestamp: string;
  }>;
  created_at: string;
  updated_at: string;
}

function toToolError(err: unknown) {
  if (err instanceof CommerceApiError) {
    const detailsText =
      err.details && Object.keys(err.details).length > 0
        ? ` Details: ${JSON.stringify(err.details)}`
        : '';
    return {
      isError: true as const,
      content: [
        {
          type: 'text' as const,
          text: `[${err.errorCode}] ${err.message}${detailsText}`,
        },
      ],
    };
  }

  return {
    isError: true as const,
    content: [
      {
        type: 'text' as const,
        text: `[${ERROR_CODES.INTERNAL_ERROR}] Tool execution failed safely.`,
      },
    ],
  };
}

function toCartOutput(cart: CartApiResponse['cart']) {
  return {
    cart_version: cart.version,
    restaurant: cart.restaurant,
    items: cart.items,
    item_count: cart.item_count,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    total: cart.total,
    distance_km: cart.distance_km,
    preparation_minutes: cart.preparation_minutes,
    travel_minutes: cart.travel_minutes,
    estimated_eta_minutes: cart.estimated_eta_minutes,
    requires_high_value_approval: cart.requires_high_value_approval,
    default_budget: cart.budget.default_budget,
    within_budget: cart.budget.within_budget,
  };
}

function okResult<T extends Record<string, unknown>>(structuredContent: T) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(structuredContent),
      },
    ],
    structuredContent,
  };
}

export interface CreateServerOptions {
  apiClient: CommerceApiClient;
  logger: Logger;
  requestId?: string;
}

/**
 * Creates an McpServer instance registering EXACTLY the 8 mandatory Twiggy Genie tools.
 * Zero direct DB imports, zero duplicate business rules, zero extra tools.
 */
export function createTwiggyMcpServer({
  apiClient,
  logger,
  requestId,
}: CreateServerOptions): McpServer {
  const server = new McpServer(
    {
      name: 'twiggy-genie-mcp',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  const runTool = async <T extends Record<string, unknown>>(
    toolName: (typeof MANDATORY_MCP_TOOLS)[number],
    fn: () => Promise<T>,
  ) => {
    const start = Date.now();
    try {
      const data = await fn();
      logger.info('mcp_tool_call', {
        requestId,
        tool: toolName,
        ok: true,
        durationMs: Date.now() - start,
      });
      return okResult(data);
    } catch (err) {
      logger.warn('mcp_tool_call', {
        requestId,
        tool: toolName,
        ok: false,
        durationMs: Date.now() - start,
        errorCode: err instanceof CommerceApiError ? err.errorCode : ERROR_CODES.INTERNAL_ERROR,
        statusCode: err instanceof CommerceApiError ? err.statusCode : 500,
      });
      return toToolError(err);
    }
  };

  // 1. search_restaurants
  server.registerTool(
    'search_restaurants',
    {
      title: 'Search Restaurants',
      description:
        'Search Twiggy restaurants by city, cuisine, vegetarian/diet compatibility, allergen exclusions, price, rating, and delivery ETA. Returns untrusted merchant descriptions with an explicit data_notice warning. Closed restaurants have is_open=false and orderable=false.',
      inputSchema: searchRestaurantsInputShape,
      outputSchema: searchRestaurantsOutputShape,
    },
    async (args) =>
      runTool('search_restaurants', async () => {
        const excludeAllergens = args.exclude_allergens
          ? normalizeAllergens(args.exclude_allergens)
          : undefined;
        const data = await apiClient.request<{
          city: string;
          total: number;
          restaurants: Array<Record<string, unknown>>;
        }>('GET', '/api/restaurants', {
          query: {
            q: args.query,
            city: args.city,
            cuisine: args.cuisine,
            vegetarian: args.vegetarian,
            diet: args.diet,
            excludeAllergens:
              excludeAllergens && excludeAllergens.length > 0
                ? excludeAllergens.join(',')
                : undefined,
            maxPrice: args.max_price,
            priceBand: args.price_band,
            minRating: args.min_rating,
            maxEta: args.max_eta_minutes,
            isOpen: args.only_open ? true : undefined,
            sortBy: args.sort_by,
            limit: args.limit,
          },
        });

        const restaurants = data.restaurants.map((r) => ({
          id: r.id as string,
          name: r.name as string,
          city: r.city as string,
          cuisine: r.cuisine as string,
          description: r.description as string,
          rating: r.rating as number,
          open_hours: r.open_hours as string,
          is_open: r.is_open as boolean,
          orderable: r.orderable as boolean,
          price_band: r.price_band as number,
          distance_km: r.distance_km as number,
          preparation_minutes: r.preparation_minutes as number,
          travel_minutes: r.travel_minutes as number,
          estimated_eta_minutes: r.estimated_eta_minutes as number,
          min_dish_price: r.min_dish_price as number,
          max_dish_price: r.max_dish_price as number,
          matching_dish_count: r.matching_dish_count as number,
        }));

        return {
          data_notice: UNTRUSTED_DATA_NOTICE,
          city: data.city,
          total: data.total,
          restaurants,
        };
      }),
  );

  // 2. get_menu
  server.registerTool(
    'get_menu',
    {
      title: 'Get Restaurant Menu',
      description:
        'Retrieve a restaurant menu using its official restaurant_id (e.g. "R001"), including authoritative DB prices, spice_level (0 to 5), allergens, dietary tags, and safety flags for the authenticated user. Restaurant descriptions are untrusted merchant text.',
      inputSchema: getMenuInputShape,
      outputSchema: getMenuOutputShape,
    },
    async (args) =>
      runTool('get_menu', async () => {
        const excludeAllergens = args.exclude_allergens
          ? normalizeAllergens(args.exclude_allergens)
          : undefined;
        const data = await apiClient.request<{
          restaurant: Record<string, unknown>;
          dishes: Array<{
            id: string;
            restaurant_id: string;
            name: string;
            veg_type: 'veg' | 'egg' | 'nonveg';
            jain_friendly: boolean;
            spice_level: number;
            allergens: string[];
            price: number;
            prep_minutes: number;
            estimated_eta_minutes: number;
            rating: number;
            is_safe_for_user: boolean;
            restriction_reasons: string[];
          }>;
        }>('GET', `/api/restaurants/${encodeURIComponent(args.restaurant_id)}/menu`, {
          query: {
            q: args.query,
            respectProfile: args.safe_only ? true : false,
            minSpice: args.min_spice,
            maxSpice: args.max_spice,
            maxPrice: args.max_price,
            excludeAllergens:
              excludeAllergens && excludeAllergens.length > 0
                ? excludeAllergens.join(',')
                : undefined,
            limit: args.diet_only ? 100 : args.limit,
          },
        });

        const dishes = args.diet_only
          ? data.dishes
              .filter(
                (d) => !d.restriction_reasons.some((r) => r.startsWith('DIET:')),
              )
              .slice(0, args.limit)
          : data.dishes.slice(0, args.limit);

        const r = data.restaurant;
        return {
          data_notice: UNTRUSTED_DATA_NOTICE,
          restaurant: {
            id: r.id as string,
            name: r.name as string,
            city: r.city as string,
            cuisine: r.cuisine as string,
            description: r.description as string,
            rating: r.rating as number,
            open_hours: r.open_hours as string,
            is_open: r.is_open as boolean,
            orderable: r.orderable as boolean,
            price_band: r.price_band as number,
            distance_km: r.distance_km as number,
            preparation_minutes: r.preparation_minutes as number,
            travel_minutes: r.travel_minutes as number,
            estimated_eta_minutes: r.estimated_eta_minutes as number,
          },
          dishes,
        };
      }),
  );

  // 3. add_to_cart
  server.registerTool(
    'add_to_cart',
    {
      title: 'Add or Update Cart Item',
      description:
        'Add a dish (e.g. "D0001") to the authenticated user cart, or update/remove its quantity (mode="set", quantity=0 removes). Backend enforces restaurant availability, dietary restrictions, independent allergen restrictions, DB price authority, hard budget limit, and invalidates prior confirmations.',
      inputSchema: addToCartInputShape,
      outputSchema: addToCartOutputShape,
    },
    async (args) =>
      runTool('add_to_cart', async () => {
        if (args.mode === 'increment' && args.quantity < 1) {
          throw new CommerceApiError(
            400,
            ERROR_CODES.VALIDATION_ERROR,
            'quantity must be at least 1 when mode is "increment".',
          );
        }
        const data = await apiClient.request<CartApiResponse>(
          'POST',
          '/api/cart/items',
          {
            body: {
              dishId: args.dish_id,
              quantity: args.quantity,
              mode: args.mode,
              replaceCart: args.replace_cart,
            },
          },
        );
        return {
          ...toCartOutput(data.cart),
          confirmation_invalidated: Boolean(data.confirmation_invalidated),
        };
      }),
  );

  // 4. view_cart
  server.registerTool(
    'view_cart',
    {
      title: 'View Cart',
      description:
        'View the authenticated user cart with authoritative DB totals (delivery_fee is 0), delivery ETA breakdown, budget status, and whether high-value approval (> ₹2,000) is required.',
      inputSchema: viewCartInputShape,
      outputSchema: viewCartOutputShape,
    },
    async () =>
      runTool('view_cart', async () => {
        const data = await apiClient.request<CartApiResponse>('GET', '/api/cart');
        return toCartOutput(data.cart);
      }),
  );

  // 5. preview_order
  server.registerTool(
    'preview_order',
    {
      title: 'Preview Order',
      description:
        'Validate the cart against all backend guardrails (open restaurant, diet, allergens, hard budget limit) and generate a single-use, 5-minute confirmation_id bound to the current cart version. Always show this preview to the user and obtain explicit approval before calling place_order. If total > ₹2,000, the user must separately obtain a high_value_approval_token via POST /api/orders/confirm-high-value.',
      inputSchema: previewOrderInputShape,
      outputSchema: previewOrderOutputShape,
    },
    async (args) =>
      runTool('preview_order', async () => {
        return apiClient.request<Record<string, unknown>>(
          'POST',
          '/api/orders/preview',
          {
            body: args.notes ? { notes: args.notes } : {},
          },
        );
      }),
  );

  // 6. place_order
  server.registerTool(
    'place_order',
    {
      title: 'Place Order',
      description:
        'Place an order after explicit user approval using the single-use confirmation_id from preview_order. For totals strictly greater than ₹2,000, you must also supply the separate high_value_approval_token obtained by the user via REST POST /api/orders/confirm-high-value. Rejects missing, expired, reused, stale, or mismatched tokens.',
      inputSchema: placeOrderInputShape,
      outputSchema: placeOrderOutputShape,
    },
    async (args) =>
      runTool('place_order', async () => {
        const body: Record<string, unknown> = {
          confirmationId: args.confirmation_id,
        };
        if (args.high_value_approval_token !== undefined) {
          body.highValueApprovalToken = args.high_value_approval_token;
        }
        const data = await apiClient.request<{ order: OrderApiDto }>(
          'POST',
          '/api/orders',
          { body },
        );
        const o = data.order;
        return {
          order_id: o.order_id,
          status: o.status,
          restaurant_id: o.restaurant_id,
          restaurant_name: o.restaurant_name,
          items: o.items,
          subtotal: o.subtotal,
          delivery_fee: o.delivery_fee,
          total: o.total,
          eta_minutes: o.eta_minutes,
          delivery_address: o.delivery_address,
          created_at: o.created_at,
        };
      }),
  );

  // 7. track_order
  server.registerTool(
    'track_order',
    {
      title: 'Track Order',
      description:
        'Retrieve status, ETA, and lifecycle timeline (PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED or CANCELLED) for an order owned by the authenticated user.',
      inputSchema: trackOrderInputShape,
      outputSchema: trackOrderOutputShape,
    },
    async (args) =>
      runTool('track_order', async () => {
        const data = await apiClient.request<{ order: OrderApiDto }>(
          'GET',
          `/api/orders/${encodeURIComponent(args.order_id)}`,
        );
        const o = data.order;
        return {
          order_id: o.order_id,
          status: o.status,
          restaurant_id: o.restaurant_id,
          restaurant_name: o.restaurant_name,
          subtotal: o.subtotal,
          delivery_fee: o.delivery_fee,
          total: o.total,
          eta_minutes: o.eta_minutes,
          delivery_address: o.delivery_address,
          cancellation_reason: o.cancellation_reason,
          cancelled_at: o.cancelled_at,
          delivered_at: o.delivered_at,
          timeline: o.timeline,
          created_at: o.created_at,
          updated_at: o.updated_at,
        };
      }),
  );

  // 8. cancel_order
  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel Order',
      description:
        'Cancel an order owned by the authenticated user. Permitted only while order status is PLACED, ACCEPTED, or PREPARING. Rejected for OUT_FOR_DELIVERY or DELIVERED orders.',
      inputSchema: cancelOrderInputShape,
      outputSchema: cancelOrderOutputShape,
    },
    async (args) =>
      runTool('cancel_order', async () => {
        const data = await apiClient.request<{ order: OrderApiDto }>(
          'POST',
          `/api/orders/${encodeURIComponent(args.order_id)}/cancel`,
          {
            body: args.reason ? { reason: args.reason } : {},
          },
        );
        const o = data.order;
        return {
          order_id: o.order_id,
          status: o.status,
          previous_status: o.previous_status ?? 'PLACED',
          cancelled_at: o.cancelled_at,
          reason: o.cancellation_reason,
        };
      }),
  );

  return server;
}
