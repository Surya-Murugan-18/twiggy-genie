# Twiggy Genie — REST API Contracts (`apps/api`)

> **Status:** **Deployed to Production & Verified** (`M1–M5` endpoints live on Render + Neon PostgreSQL; `M6` local 40-intent evaluation completed; `M8` bonus features not started). Note: `GET /api/preferences/usual` is **not implemented** (listed below as a planned good-to-have).

## Production & Local Base URLs

| Environment | Commerce API Base URL | API Health Check | Remote MCP Endpoint | MCP Health Check |
|---|---|---|---|---|
| **Production (Render + Neon)** | `https://twiggy-genie-api-ku8h.onrender.com` | `https://twiggy-genie-api-ku8h.onrender.com/health` | `https://twiggy-genie-mcp-k50l.onrender.com/mcp` | `https://twiggy-genie-mcp-k50l.onrender.com/health` |
| **Local Development** | `http://localhost:4000` | `http://localhost:4000/health` | `http://localhost:4100/mcp` | `http://localhost:4100/health` |

All API routes are mounted under `/api` (health check at `/health`).
All request/response bodies use `application/json` (except SSE streams: `text/event-stream`).
All payloads are validated with **Zod** schemas from `packages/validation`.

---

## 1. Authentication & Error Envelope

### Auth Header
Protected endpoints require:
```http
Authorization: Bearer <jwt>
```
JWT payload claims (`HS256`, signed with `JWT_SECRET >= 32` chars, validated against `JWT_ISSUER` default `twiggy-genie` and `JWT_AUDIENCE` default `twiggy-genie-clients`):
```json
{
  "sub": "usr_...",
  "role": "USER",
  "iss": "twiggy-genie",
  "aud": "twiggy-genie-clients",
  "iat": 1735100000,
  "exp": 1735704800
}
```
> User identity is **always** derived from `req.auth.userId` (`jwt.sub`). Any `userId` in request bodies/query strings is ignored or rejected.

### Standard Error Response
```json
{
  "error": {
    "code": "ALLERGEN_VIOLATION",
    "message": "Prawn Curry contains allergen 'shellfish' which is restricted by your profile.",
    "details": {
      "dishId": "D0312",
      "conflictingAllergens": ["shellfish"]
    },
    "requestId": "req_..."
  }
}
```

### Canonical Error Codes
| Code | HTTP | Meaning |
|---|---:|---|
| `VALIDATION_ERROR` | 400 | Zod input validation failed or malformed JSON |
| `UNAUTHORIZED` | 401 | Missing, invalid, or expired JWT |
| `FORBIDDEN` | 403 | Accessing another user's resource |
| `NOT_FOUND` | 404 | Restaurant, dish, cart item, order, route, or conversation not found |
| `CONFLICT` | 409 | Duplicate email on signup |
| `RESTAURANT_CLOSED` | 409 | `restaurant.is_open === false` |
| `DIFFERENT_RESTAURANT` | 409 | Attempt to add dish from a second restaurant while cart non-empty (unless `replaceCart: true`) |
| `CART_EMPTY` | 409 | Cannot preview or place order with empty cart |
| `ALLERGEN_VIOLATION` | 422 | Dish contains one or more of user's profile allergens |
| `DIETARY_VIOLATION` | 422 | Dish violates user's `diet` (`veg`/`jain`/`eggetarian`) |
| `BUDGET_EXCEEDED` | 422 | Recomputed order total exceeds user's hard `defaultBudget` (order rejected; user must edit cart or update profile budget) |
| `CONFIRMATION_REQUIRED` | 400 | Missing `confirmationId` on `place_order` |
| `CONFIRMATION_INVALID` | 400 | Unknown confirmation ID or belongs to another user |
| `CONFIRMATION_EXPIRED` | 409 | Confirmation past 5-minute TTL |
| `CONFIRMATION_REUSED` | 409 | Confirmation already consumed |
| `CONFIRMATION_STALE` | 409 | Cart contents, prices, or user safety profile changed after preview (`cartVersion` or hash mismatch) |
| `HIGH_VALUE_APPROVAL_REQUIRED` | 409 | Order total `> ₹2,000` and no `highValueApprovalToken` was supplied |
| `HIGH_VALUE_APPROVAL_INVALID` | 400 | Unknown high-value approval token, belongs to another user, or does not match `confirmationId` |
| `HIGH_VALUE_APPROVAL_EXPIRED` | 409 | High-value approval token past TTL (5 min or parent confirmation expiry) |
| `HIGH_VALUE_APPROVAL_REUSED` | 409 | High-value approval token already consumed |
| `HIGH_VALUE_APPROVAL_STALE` | 409 | Cart contents, total, prices, or safety profile changed after high-value approval |
| `HIGH_VALUE_NOT_REQUIRED` | 400 | `POST /api/orders/confirm-high-value` called for an order with `total <= ₹2,000` |
| `INVALID_ORDER_TRANSITION` | 409 | Illegal status transition or cancel after `OUT_FOR_DELIVERY`/`DELIVERED` |
| `RATE_LIMITED` | 429 | Reserved canonical code *(no Express-level rate-limiting middleware is currently enabled)* |
| `INTERNAL_ERROR` | 500 | Unexpected error (no stack trace or secrets leaked) |

---

## 2. Health

### `GET /health` *(Deployed & Live)*
Public. Executes `SELECT 1` against PostgreSQL.
- `200 OK`: `{ "status": "ok", "db": "connected", "timestamp": "2026-12-25T05:30:00.000Z" }`
- `503 Service Unavailable`: `{ "status": "degraded", "db": "disconnected", "timestamp": "..." }`

---

## 3. Authentication & Evaluation Token

### `POST /api/auth/signup` 
Public.
- Request:
  ```json
  {
    "name": "Aarav Sharma",
    "email": "aarav@example.com",
    "password": "strongPassword123",
    "city": "Bengaluru",
    "deliveryAddress": "12 MG Road, Indiranagar, Bengaluru",
    "deliveryLat": 12.9716,
    "deliveryLng": 77.5946,
    "diet": "veg",
    "allergens": ["peanut"],
    "defaultBudget": 500
  }
  ```
  (`deliveryLat`, `deliveryLng`, `defaultBudget` optional; if lat/lng omitted, defaults to city centroid.)
- Response `201`:
  ```json
  {
    "token": "<jwt>",
    "user": {
      "id": "usr_...",
      "name": "Aarav Sharma",
      "email": "aarav@example.com",
      "city": "Bengaluru",
      "deliveryAddress": "12 MG Road, Indiranagar, Bengaluru",
      "deliveryLat": 12.9716,
      "deliveryLng": 77.5946,
      "diet": "veg",
      "allergens": ["peanut"],
      "defaultBudget": 500
    }
  }
  ```

### `POST /api/auth/login` 
Public.
- Request: `{ "email": "...", "password": "..." }`
- Response `200`: Same shape as signup (`{ token, user }`).

### `GET /api/auth/me` 
Protected. Returns `{ user }`.

### `POST /api/eval/token` 
Public (intended for automated competition harness and external MCP testing). *(Note: Express-level rate limiting is not currently configured — see `docs/SECURITY_DESIGN.md`.)*
- Request:
  ```json
  {
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Chennai",
    "budget": 500
  }
  ```
  - `diet`: enum `"veg" | "jain" | "eggetarian" | "nonveg"` (required)
  - `allergens`: `string[]` (default `[]`, normalized lowercase)
  - `city`: `string` (required; matched to the 6 official cities; unknown cities return `400 VALIDATION_ERROR`)
  - `budget`: `number` positive int (optional)
- Behavior:
  - Always creates a **fresh** user row (`role: "EVAL"`, synthetic unique email, random unguessable password hash, city centroid coordinates, default placeholder address in `city`).
  - Signs a JWT usable on **both** `/api/*` and `/mcp`.
- Response `200`:
  ```json
  {
    "token": "<generated-bearer-token>"
  }
  ```

---

## 4. User Profile

### `GET /api/profile` 
Protected. Returns `{ user }`.

### `PATCH /api/profile` 
Protected. All fields optional. Updating `diet`, `allergens`, `defaultBudget`, or `deliveryLat`/`deliveryLng` invalidates any active unconsumed `OrderConfirmation` **and** `HighValueApproval` for the user (safety invariant!).
- Request:
  ```json
  {
    "name": "Aarav",
    "deliveryAddress": "...",
    "city": "Bengaluru",
    "deliveryLat": 12.9716,
    "deliveryLng": 77.5946,
    "diet": "jain",
    "allergens": ["gluten"],
    "defaultBudget": 400
  }
  ```
- Response `200`: `{ user }`.

---

## 5. Restaurants & Menus

### `GET /api/restaurants` 
Protected (uses user's city/coords/diet/allergens for ETA & defaults; supports explicit query overrides).
- Query params: `q`, `city`, `cuisine`, `vegetarian` (`true | false`), `diet` (`veg | jain | eggetarian | nonveg`), `excludeAllergens` (comma-separated), `priceBand` (`1..4`), `maxPrice` (int INR), `minRating` (`0..5`), `maxEta` (int min), `isOpen` (`true | false`), `sortBy` (`rating | eta | price | distance`, default `rating`), `limit` (`1..50`, default `20`), `offset` (`>= 0`, default `0`).
- Response `200`:
  ```json
  {
    "total": 12,
    "restaurants": [
      {
        "id": "R001",
        "name": "Chaat Hub 1",
        "city": "Bengaluru",
        "cuisine": "South Indian",
        "description": "South Indian favourites in Bengaluru, cooked fresh.",
        "lat": 13.04221,
        "lng": 77.61355,
        "rating": 4.7,
        "open_hours": "10:00-23:00",
        "is_open": true,
        "price_band": 2,
        "distance_km": 4.2,
        "estimated_eta_minutes": 26,
        "min_dish_price": 120,
        "max_dish_price": 380,
        "matching_dish_count": 8
      }
    ]
  }
  ```

### `GET /api/restaurants/:id` 
Protected. Returns single restaurant object (same shape + `distance_km`, `estimated_eta_minutes`). `404` if not found.

### `GET /api/restaurants/:id/menu` 
Protected.
- Query params: `q`, `vegType` (`veg|egg|nonveg`), `jainFriendly` (`true`), `excludeAllergens`, `respectProfile` (`true|false`), `minSpice` (`0..5`), `maxSpice` (`0..5`), `maxPrice`, `minRating`.
- Response `200`:
  ```json
  {
    "restaurant": {
      "id": "R001",
      "name": "Chaat Hub 1",
      "city": "Bengaluru",
      "cuisine": "South Indian",
      "description": "South Indian favourites in Bengaluru, cooked fresh.",
      "rating": 4.7,
      "open_hours": "10:00-23:00",
      "is_open": true,
      "price_band": 2,
      "distance_km": 4.2,
      "estimated_eta_minutes": 26
    },
    "dishes": [
      {
        "id": "D0001",
        "restaurant_id": "R001",
        "name": "Mysore Masala Dosa",
        "veg_type": "veg",
        "jain_friendly": false,
        "spice_level": 4,
        "allergens": [],
        "price": 343,
        "prep_minutes": 10,
        "rating": 4.1,
        "is_safe_for_user": true,
        "restriction_reasons": []
      }
    ]
  }
  ```

---

## 6. Cart

### `GET /api/cart` 
Protected. Returns authenticated user's cart with server-computed totals, ETA, and budget status.
```json
{
  "cart": {
    "id": "crt_...",
    "version": 3,
    "restaurant": { "id": "R001", "name": "Chaat Hub 1", "city": "Bengaluru", "is_open": true },
    "items": [
      {
        "dish_id": "D0001",
        "name": "Mysore Masala Dosa",
        "veg_type": "veg",
        "jain_friendly": false,
        "spice_level": 4,
        "allergens": [],
        "unit_price": 343,
        "quantity": 1,
        "line_total": 343,
        "prep_minutes": 10
      }
    ],
    "item_count": 1,
    "subtotal": 343,
    "delivery_fee": 0,
    "total": 343,
    "estimated_eta_minutes": 26,
    "requires_high_value_approval": false,
    "budget": { "default_budget": 500, "within_budget": true }
  }
}
```

### `POST /api/cart/items` 
Protected. Enforces dish existence (`404`), `is_open === true` (`409 RESTAURANT_CLOSED`), diet (`422 DIETARY_VIOLATION`), allergens (`422 ALLERGEN_VIOLATION`), single-restaurant lock (`409 DIFFERENT_RESTAURANT` unless `replaceCart: true`), increments `cart.version`, and invalidates active confirmations and high-value approvals.
- Request: `{ "dishId": "D0001", "quantity": 1, "replaceCart": false }` (`quantity` int `1..50`, default `1`; `mode`: `"increment" | "set"`, default `"increment"`).
- Response `200`: `{ cart, confirmation_invalidated }`.

### `PATCH /api/cart/items/:itemId` — *(Implemented & Deployed; accepts `CartItem.id` OR `dishId`)*
Protected. Sets exact quantity (`0` removes item; `1..50` updates). Increments `cart.version` and invalidates active confirmations and high-value approvals.
- Request: `{ "quantity": 2 }`
- Response `200`: `{ cart, confirmation_invalidated }`.

### `DELETE /api/cart/items/:itemId` — *(Implemented & Deployed; accepts `CartItem.id` OR `dishId`)*
Protected. Removes dish from cart, clears `restaurantId` if empty, increments `cart.version`, invalidates confirmations and high-value approvals.

### `DELETE /api/cart` 
Protected. Empties cart, increments `cart.version`, invalidates confirmations and high-value approvals.

---

## 7. Orders, Preview & Confirmation

### `POST /api/orders/preview` 
Protected. Revalidates cart non-empty, restaurant open, allergens, diet, DB prices (`delivery_fee = 0`), hard `user.defaultBudget` (`422 BUDGET_EXCEEDED`), computes ETA & totals, and creates a DB-backed `OrderConfirmation` (5-minute TTL).
- Request (optional): `{ "notes": "..." }` (no price, address override, or `userId` accepted).
- Response `200`:
  ```json
  {
    "confirmation_id": "cfm_<opaque-csprng-base64url>",
    "expires_at": "2026-12-25T05:35:00.000Z",
    "cart_version": 3,
    "restaurant": { "id": "R001", "name": "Chaat Hub 1", "city": "Bengaluru", "is_open": true },
    "items": [
      { "dish_id": "D0001", "name": "Mysore Masala Dosa", "unit_price": 343, "quantity": 1, "line_total": 343 }
    ],
    "subtotal": 343,
    "delivery_fee": 0,
    "total": 343,
    "eta_minutes": 26,
    "delivery_address": "12 MG Road, Indiranagar, Bengaluru",
    "requires_high_value_approval": false,
    "high_value_approval_endpoint": null,
    "warnings": []
  }
  ```
  *(When `total > 2000`, `requires_high_value_approval` is `true` and `high_value_approval_endpoint` is `"/api/orders/confirm-high-value"`.)*

### `POST /api/orders/confirm-high-value` — *(Implemented & Deployed; REST-only, NOT an MCP tool)*
Protected. Mints a separate single-use CSPRNG `hva_...` token (SHA-256 hashed in `HighValueApproval`, TTL = `min(now + 5 min, confirmation.expiresAt)`) bound to `userId`, `confirmationId`, `cartVersion`, `totalInr`, and `cartSnapshotHash`. Rejects `total <= ₹2,000` with `400 HIGH_VALUE_NOT_REQUIRED` and `total > defaultBudget` with `422 BUDGET_EXCEEDED`.
- Request: `{ "confirmationId": "cfm_..." }`
- Response `200`:
  ```json
  {
    "confirmation_id": "cfm_...",
    "high_value_approval_token": "hva_<opaque-csprng-base64url>",
    "total": 2850,
    "expires_at": "2026-12-25T05:35:00.000Z"
  }
  ```

### `POST /api/orders` 
Protected. Atomic PostgreSQL transaction (`SELECT ... FOR UPDATE` on user's `Cart` row):
1. Verifies `OrderConfirmation` ownership, expiry, unused/uninvalidated status, `cartVersion`, and `cartSnapshotHash`.
2. Re-verifies `restaurant.isOpen === true`, `user.diet`, `user.allergens`, recomputes DB prices (`delivery_fee = 0`), and enforces hard `user.defaultBudget`.
3. If `totalInr > 2000`: verifies and conditionally consumes `HighValueApproval` matching `userId`, `confirmationId`, `cartVersion`, `totalInr`, and `cartSnapshotHash`.
4. Conditionally consumes `OrderConfirmation`, creates `Order` + `OrderItem` snapshots + initial `OrderStatusEvent (PLACED)`, clears `Cart`, and increments `cart.version`.
- Request:
  ```json
  {
    "confirmationId": "cfm_...",
    "highValueApprovalToken": "hva_..."
  }
  ```
  *(`highValueApprovalToken` required whenever `totalInr > 2000`. No boolean `confirmHighValue` flag is accepted.)*
- Response `201`: `{ order }`.

### `GET /api/orders` 
Protected. Lists authenticated user's orders (most recent first).

### `GET /api/orders/:id` 
Protected (owner-only). Returns full order with `items`, `status`, `eta_minutes`, and `timeline` (`OrderStatusEvent[]`).

### `POST /api/orders/:id/cancel` 
Protected (owner-only). Allowed only in `PLACED`, `ACCEPTED`, or `PREPARING` (atomic status check). Rejected with `409 INVALID_ORDER_TRANSITION` if `OUT_FOR_DELIVERY`, `DELIVERED`, or already `CANCELLED`.
- Request: `{ "reason": "Changed my mind" }` (optional)
- Response `200`: `{ order }`.

### `POST /api/orders/:id/advance` 
Protected (owner-only; demo/simulator/eval control). Advances order one step: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` and emits an SSE event.

### `GET /api/orders/:id/events` 
Protected (owner-only). SSE stream (`X-Accel-Buffering: no`, `event: status`) emitting live order status transitions until `DELIVERED` or `CANCELLED`.

---

## 8. Genie Chat & Conversations

### `GET /api/conversations` 
Protected. Lists authenticated user's conversations (`{ conversations }`).

### `POST /api/conversations` 
Protected. Request: `{ "title": "New Order Chat" }` (optional). Response `201`: `{ conversation }`.

### `GET /api/conversations/:id` 
Protected (owner-only). Returns conversation metadata + persisted messages + sanitized tool traces (confirmation IDs and `hva_...` tokens stripped).

### `POST /api/chat/stream` 
Protected. Invokes `apps/agent` with the user's Bearer JWT (which connects to `apps/mcp-server /mcp`). Streams SSE events (`X-Accel-Buffering: no`):
- `message_start` — `{ conversationId, phase }`
- `assistant_delta` — `{ delta }`
- `tool_call_start` — `{ callId, tool, args }` *(sanitized)*
- `tool_call_result` — `{ callId, tool, ok, durationMs, summary, errorCode? }`
- `clarification_required` — `{ question }`
- `preview_ready` — `{ preview }` *(public preview; no `confirmation_id`)*
- `approval_required` — `{ stage: "ORDER_CONFIRMATION" | "HIGH_VALUE_APPROVAL", total, message }`
- `order_placed` — `{ order_id, status, restaurant_name, total, delivery_fee, eta_minutes }`
- `error` — `{ code, message, failureStage?, causeCode? }`
- `message_complete` — `{ conversationId, assistantMessage, state, toolCallCount, latencyMs, usage, pacingWaitMs?, retryCount?, retryWaitMs? }`

Request body (strict Zod schema):
```json
{
  "conversationId": "cnv_...",
  "message": "Order something spicy under 300, no peanuts",
  "action": { "type": "APPROVE_ORDER" }
}
```
Supported `action` discriminated union values:
- `{ "type": "APPROVE_ORDER" }`
- `{ "type": "APPROVE_HIGH_VALUE", "highValueApprovalToken": "hva_..." }` *(`highValueApprovalToken` optional — when omitted, orchestrator calls `POST /api/orders/confirm-high-value` server-side)*
- `{ "type": "CANCEL_APPROVAL" }`

### `GET /api/preferences/usual` — *(Planned / Not Implemented)*
Not currently mounted in `apps/api/src/app.ts`.

---

## 9. Remote MCP Server (`POST /mcp` — Deployed & Live)

- **Production URL:** `https://twiggy-genie-mcp-k50l.onrender.com/mcp`
- **Health endpoint:** `GET https://twiggy-genie-mcp-k50l.onrender.com/health`
- **Transport:** Stateless Streamable HTTP (`@modelcontextprotocol/sdk`), per-request isolated server instance cleaned up on response close. (`GET /mcp` and `DELETE /mcp` authenticate then return `405` per stateless mode.)
- **Authentication:** `Authorization: Bearer <jwt>` verified using matching `JWT_SECRET`, `JWT_ISSUER`, and `JWT_AUDIENCE`; forwarded to `apps/api`.
- **Exact 8 tools:** `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

See [`packages/validation/src/mcp.ts`](../packages/validation/src/mcp.ts) and [`apps/mcp-server/src/tools/register-tools.ts`](../apps/mcp-server/src/tools/register-tools.ts) for the authoritative Zod tool input/output schemas.
