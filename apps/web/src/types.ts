export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type VegType = 'veg' | 'egg' | 'nonveg';
export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export type AgentOrderPhase =
  | 'IDLE'
  | 'BUILDING_CART'
  | 'PREVIEW_READY'
  | 'AWAITING_APPROVAL'
  | 'AWAITING_HIGH_VALUE_APPROVAL'
  | 'ORDER_PLACED';

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  role: 'USER' | 'EVAL';
  city: string;
  deliveryAddress: string;
  deliveryLat: number;
  deliveryLng: number;
  diet: Diet;
  allergens: string[];
  defaultBudget: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface RestaurantDto {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  orderable: boolean;
  price_band: number;
  distance_km: number;
  preparation_minutes: number;
  travel_minutes: number;
  estimated_eta_minutes: number;
  min_dish_price?: number;
  max_dish_price?: number;
  matching_dish_count?: number;
}

export interface DishDto {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  estimated_eta_minutes: number;
  rating: number;
  is_safe_for_user: boolean;
  restriction_reasons: string[];
}

export interface CartItemDto {
  id: string;
  dish_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
}

export interface CartDto {
  id: string;
  version: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
    is_open: boolean;
    orderable: boolean;
  } | null;
  items: CartItemDto[];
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
}

export interface PublicPreviewDto {
  expires_at: string;
  cart_version: number;
  restaurant_id: string;
  restaurant_name: string;
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number;
  requires_high_value_approval: boolean;
  warnings: string[];
}

export interface OrderTimelineEvent {
  status: OrderStatus;
  note: string;
  timestamp: string;
}

export interface OrderDto {
  order_id: string;
  status: OrderStatus;
  restaurant_id: string;
  restaurant_name: string;
  items: Array<{
    dish_id: string;
    name: string;
    veg_type: VegType;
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
  timeline: OrderTimelineEvent[];
  created_at: string;
  updated_at: string;
}

export interface ToolTraceItem {
  callId: string;
  tool: string;
  status: 'running' | 'ok' | 'error';
  durationMs?: number;
  summary: string;
  errorCode?: string;
}

export interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolTraces: ToolTraceItem[];
  createdAt: string;
  isError?: boolean;
  retryText?: string;
  clarificationQuestion?: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface ApprovalPromptState {
  stage: 'ORDER_CONFIRMATION' | 'HIGH_VALUE_APPROVAL';
  total: number;
  message: string;
}

export interface OrderPlacedCardData {
  order_id: string;
  status: string;
  restaurant_name: string;
  total: number;
  delivery_fee: number;
  eta_minutes: number;
}
