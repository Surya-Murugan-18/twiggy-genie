import type { Diet } from '@twiggy/shared';

export type AgentOrderPhase =
  | 'IDLE'
  | 'BUILDING_CART'
  | 'PREVIEW_READY'
  | 'AWAITING_APPROVAL'
  | 'AWAITING_HIGH_VALUE_APPROVAL'
  | 'ORDER_PLACED';

export interface SummarizedRestaurant {
  index: number; // 1-based for "the second one"
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  is_open: boolean;
  estimated_eta_minutes: number;
}

export interface SummarizedDish {
  id: string;
  name: string;
  price: number;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  is_safe_for_user: boolean;
}

export interface ExtractedConstraints {
  city?: string;
  cuisine?: string;
  requestedDiet?: Diet;
  requestedAllergens?: string[];
  maxBudget?: number;
  maxEtaMinutes?: number;
  partySize?: number;
}

export interface PendingPreview {
  confirmationId: string; // server-side only — NEVER emitted in SSE or LLM prompt
  expiresAt: string;
  cartVersion: number;
  restaurantId: string;
  restaurantName: string;
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  subtotal: number;
  deliveryFee: number;
  total: number;
  etaMinutes: number;
  deliveryAddress: string;
  requiresHighValueApproval: boolean;
  warnings: string[];
}

export interface ConversationState {
  phase: AgentOrderPhase;
  lastRestaurants: SummarizedRestaurant[];
  activeRestaurantId: string | null;
  activeRestaurantName: string | null;
  lastMenuDishes: SummarizedDish[];
  constraints: ExtractedConstraints;
  pendingPreview: PendingPreview | null;
  normalApproved: boolean;
  highValueApproved: boolean;
  lastOrderId: string | null;
}

export function createInitialConversationState(): ConversationState {
  return {
    phase: 'IDLE',
    lastRestaurants: [],
    activeRestaurantId: null,
    activeRestaurantName: null,
    lastMenuDishes: [],
    constraints: {},
    pendingPreview: null,
    normalApproved: false,
    highValueApproved: false,
    lastOrderId: null,
  };
}

export function toPublicPreview(preview: PendingPreview) {
  return {
    expires_at: preview.expiresAt,
    cart_version: preview.cartVersion,
    restaurant_id: preview.restaurantId,
    restaurant_name: preview.restaurantName,
    items: preview.items,
    subtotal: preview.subtotal,
    delivery_fee: preview.deliveryFee,
    total: preview.total,
    eta_minutes: preview.etaMinutes,
    requires_high_value_approval: preview.requiresHighValueApproval,
    warnings: preview.warnings,
  };
}

export function toPublicState(state: ConversationState) {
  return {
    phase: state.phase,
    active_restaurant_id: state.activeRestaurantId,
    active_restaurant_name: state.activeRestaurantName,
    constraints: state.constraints,
    pending_preview: state.pendingPreview
      ? toPublicPreview(state.pendingPreview)
      : null,
    normal_approved: state.normalApproved,
    high_value_approved: state.highValueApproved,
    last_order_id: state.lastOrderId,
  };
}

export interface AuthoritativeUserProfile {
  userId: string;
  name: string;
  city: string;
  diet: Diet;
  allergens: string[];
  defaultBudget: number | null;
}

export interface AgentHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ToolCallTraceEntry {
  callId: string;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  durationMs: number;
  summary: string;
  errorCode?: string;
}

export type AgentActionInput =
  | { type: 'APPROVE_ORDER' }
  | {
      type: 'APPROVE_HIGH_VALUE';
      highValueApprovalToken?: string;
    }
  | { type: 'CANCEL_APPROVAL' };

export type AgentStreamEvent =
  | { event: 'message_start'; data: { conversationId: string; phase: AgentOrderPhase } }
  | { event: 'assistant_delta'; data: { delta: string } }
  | {
      event: 'tool_call_start';
      data: { callId: string; tool: string; args: Record<string, unknown> };
    }
  | {
      event: 'tool_call_result';
      data: {
        callId: string;
        tool: string;
        ok: boolean;
        durationMs: number;
        summary: string;
        errorCode?: string;
      };
    }
  | { event: 'clarification_required'; data: { question: string } }
  | { event: 'preview_ready'; data: { preview: ReturnType<typeof toPublicPreview> } }
  | {
      event: 'approval_required';
      data: {
        stage: 'ORDER_CONFIRMATION' | 'HIGH_VALUE_APPROVAL';
        total: number;
        message: string;
      };
    }
  | {
      event: 'order_placed';
      data: {
        order_id: string;
        status: string;
        restaurant_name: string;
        total: number;
        delivery_fee: number;
        eta_minutes: number;
      };
    }
  | {
      event: 'error';
      data: {
        code: string;
        message: string;
        failureStage?: string;
        causeCode?: string;
      };
    }
  | {
      event: 'message_complete';
      data: {
        conversationId: string;
        assistantMessage: string;
        state: ReturnType<typeof toPublicState>;
        toolCallCount: number;
        latencyMs: number;
        usage: {
          promptTokens: number;
          completionTokens: number;
          totalTokens: number;
        };
        pacingWaitMs?: number;
        retryCount?: number;
        retryWaitMs?: number;
      };
    };
