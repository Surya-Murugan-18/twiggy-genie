# Twiggy Genie — System Architecture

> **Status:** **Deployed to Production** — Vercel (`apps/web`), Render (`twiggy-genie-api` hosting `apps/api` + `apps/agent`, and `twiggy-genie-mcp` hosting `apps/mcp-server`), and Neon PostgreSQL (`neondb`, AWS Asia Pacific – Singapore, seeded with `120` restaurants and `3,000` dishes). Local verification baseline: `11/11` test files (`79/79` tests passing), Playwright Chromium E2E passing (deterministic local LLM stub), and `40/40` historical local real-provider evaluation intents executed across two runs (`32/40 = 80%`, `0` constraint violations). **M8 (Bonus) not started.**

---

## 1. High-Level Architecture (Production vs. Local Development)

Twiggy Genie strictly separates the **Commerce API** (system of record & backend guardrails), **Remote MCP Server** (stateless Streamable HTTP adapter exposing exactly 8 typed tools), **Genie AI Agent** (provider-agnostic orchestrator consuming `/mcp` identically to external clients), and **Genie Web App** (React + Vite + Tailwind CSS UI).

### 1.1 Production Deployment Topology

```mermaid
flowchart LR
    External["External AI Assistants (MCP SDK / Inspector)"]
    Browser["User Browser"]

    subgraph Vercel["Vercel (Static Site)"]
        Web["apps/web — twiggy-genie-nu-inky.vercel.app"]
    end

    subgraph Render["Render (Web Services)"]
        Api["twiggy-genie-api (apps/api + in-process apps/agent)<br/>twiggy-genie-api-ku8h.onrender.com"]
        Mcp["twiggy-genie-mcp (apps/mcp-server /mcp)<br/>twiggy-genie-mcp-k50l.onrender.com"]
    end

    subgraph Neon["Neon PostgreSQL (AWS Singapore)"]
        PG[("neondb (120 restaurants, 3,000 dishes)")]
    end

    LLM["External LLM Provider (Native Tool Calling)"]

    Browser --> Web
    Web -- "HTTPS REST + SSE (Bearer JWT)" --> Api
    Api -- "Native Tool Calling (HTTPS)" --> LLM
    Api -- "Streamable HTTP POST /mcp (Bearer JWT)" --> Mcp
    External -- "Streamable HTTP POST /mcp (Bearer JWT)" --> Mcp
    Mcp -- "HTTPS REST (forwarded Bearer JWT)" --> Api
    Api -- "Prisma over SSL" --> PG
```

### 1.2 Local Development Topology

```mermaid
flowchart LR
    Browser["Browser (localhost:5173)"]
    Web["apps/web (Vite dev server :5173)"]
    Api["apps/api + apps/agent (:4000)"]
    Mcp["apps/mcp-server /mcp (:4100)"]
    PG[("Local PostgreSQL 18.1 (:5432)")]
    LLM["LLM Provider API"]

    Browser --> Web
    Web -- "Vite proxy /api & /health" --> Api
    Api -- "POST http://localhost:4100/mcp" --> Mcp
    Mcp -- "http://localhost:4000/api/*" --> Api
    Api --> PG
    Api --> LLM
```

### Architectural Invariants
1. **Single ordering path through MCP:** Both external AI assistants and `apps/agent` call **only** `apps/mcp-server` (`/mcp`) with the user's Bearer JWT. Neither `apps/agent` nor `apps/mcp-server` imports Prisma or `@twiggy/database`.
2. **Backend-enforced guardrails:** Diet (`veg`, `jain`, `eggetarian`, `nonveg`), independent allergen checks, hard `defaultBudget` (`422 BUDGET_EXCEEDED`), authoritative restaurant availability (`is_open === true`), DB-authoritative prices, `delivery_fee = 0`, single-use SHA-256 `OrderConfirmation`, separate single-use SHA-256 `HighValueApproval` (strictly `total > ₹2,000`), and per-user ownership isolation are all enforced inside `apps/api` and PostgreSQL transactions.
3. **Stateless MCP transport:** Carts, orders, confirmations, high-value approvals, conversations, and messages live in PostgreSQL. `apps/mcp-server` uses stateless `StreamableHTTPServerTransport` (creating an isolated `McpServer` + transport per authenticated `POST /mcp` request and closing both on response close).
4. **Authorized REST exception for >₹2,000 high-value approval:** Minting a `HighValueApproval` token (`hva_...`) uses `POST /api/orders/confirm-high-value` exclusively after distinct explicit user approval — deliberately **not** exposed as an MCP tool so an LLM can never self-approve high-value orders.

---

## 2. Deployment Responsibilities & Service Endpoints

| Service | Host | Responsibility | Production Endpoint(s) |
|---|---|---|---|
| `apps/web` | Vercel (`Twiggy Genie`) | React 19 SPA, streaming chat UI, safe Markdown rendering (`react-markdown` + `remark-gfm`), tool trace, live cart, approval cards, order tracking | `https://twiggy-genie-nu-inky.vercel.app/` |
| `apps/api` | Render (`twiggy-genie-api`) | Auth, profiles, `/api/eval/token`, Commerce API, guardrails, confirmations, order lifecycle, SSE chat & order streams, in-process `apps/agent` host | `https://twiggy-genie-api-ku8h.onrender.com` · `/health` |
| `apps/mcp-server` | Render (`twiggy-genie-mcp`) | Remote MCP server exposing exact 8 typed tools over stateless Streamable HTTP, Bearer JWT verification, REST proxy to `apps/api` | `https://twiggy-genie-mcp-k50l.onrender.com/mcp` · `/health` |
| `neondb` | Neon (AWS ap-southeast-1, Singapore) | Persistent PostgreSQL storage for users, official dataset (`120` restaurants, `3,000` dishes), carts, confirmations, approvals, orders, conversations | Managed PostgreSQL (credentials kept strictly in env vars) |

---

## 3. Communication Flows, Auth & CORS

### 3.1 Request & Authentication Flows
- **Frontend → API (`apps/web` → `apps/api`):**
  - Sends `Authorization: Bearer <jwt>` on every protected REST call and on SSE streams via `fetch()` (`POST /api/chat/stream`, `GET /api/orders/:id/events`) so JWTs never appear in URL query strings.
  - Session JWT is stored only in `sessionStorage` in the browser.
- **API → Agent (`apps/api` → `apps/agent`):**
  - Invoked in-process inside `ChatService.handleChatTurn()`. The agent receives the authoritative profile from PostgreSQL, the user's Bearer JWT, persisted conversation state, and up to the last 16 messages.
- **Agent → MCP (`apps/agent` → `apps/mcp-server`):**
  - Connects to `MCP_ENDPOINT_URL` (`https://twiggy-genie-mcp-k50l.onrender.com/mcp`) via the official MCP SDK `StreamableHTTPClientTransport` using the user's Bearer JWT.
- **MCP → Commerce API (`apps/mcp-server` → `apps/api`):**
  - `apps/mcp-server` verifies the `HS256` JWT locally (matching `JWT_SECRET`, `JWT_ISSUER`, `JWT_AUDIENCE`, expiration, `sub`, and `role`) without touching PostgreSQL, then forwards the Bearer token over HTTPS to `API_BASE_URL` (`https://twiggy-genie-api-ku8h.onrender.com`).
  - `apps/api` re-verifies the JWT and confirms user existence against Neon PostgreSQL.
- **API → Database (`apps/api` → Neon PostgreSQL):**
  - Sole database consumer via `packages/database` (Prisma ORM). Parameterized `$queryRaw` tagged templates are used only for `SELECT 1` health checks and `SELECT ... FOR UPDATE` cart row locking.

### 3.2 CORS Configuration
Both `apps/api` and `apps/mcp-server` enforce an allowlist parsed from `CORS_ORIGINS` (requests without an `Origin` header, such as server-to-server, curl, or MCP SDK clients, are permitted):
- **Production:** `CORS_ORIGINS=https://twiggy-genie-nu-inky.vercel.app` (no trailing slash).
- **Local dev:** `CORS_ORIGINS=http://localhost:5173`.
- `credentials: true` is enabled; allowed headers include `Content-Type`, `Authorization`, `X-Request-Id` (plus `Accept`, `Mcp-Session-Id`, `Mcp-Protocol-Version`, `Last-Event-Id` on MCP).

### 3.3 Production Environment Variables (Names Only)

| Variable | API (Render) | MCP (Render) | Web (Vercel) | Purpose |
|---|---:|---:|---:|---|
| `DATABASE_URL` | Required | — | — | Neon PostgreSQL URL (direct URL for `migrate deploy` / `db:seed`) |
| `JWT_SECRET` | Required | Required *(identical)* | — | Random secret (`>= 32` chars) |
| `JWT_ISSUER` / `JWT_AUDIENCE` | Optional | Optional *(matching)* | — | Defaults: `twiggy-genie` / `twiggy-genie-clients` |
| `API_PORT` / `MCP_PORT` | Required on Render | Required on Render | — | Must match Render's routed port (`config.ts` does not read `PORT`) |
| `API_BASE_URL` | Required | Required | — | `https://twiggy-genie-api-ku8h.onrender.com` |
| `MCP_ENDPOINT_URL` | Required | — | — | `https://twiggy-genie-mcp-k50l.onrender.com/mcp` |
| `CORS_ORIGINS` | Required | Required | — | `https://twiggy-genie-nu-inky.vercel.app` |
| `VITE_API_BASE_URL` | — | — | Required | `https://twiggy-genie-api-ku8h.onrender.com` (build-time) |
| `LLM_PROVIDER` / `LLM_MODEL` / `LLM_API_KEY` | Required for chat | — | — | Provider-agnostic native tool-calling config (`LLM_BASE_URL` optional) |
| `LLM_MIN_INTERVAL_MS` / `LLM_MAX_RETRIES_429` | Optional | — | — | Defaults `0` / `0` (cap `3`) |
| `LLM_MAX_RETRIES_CONNECT` / `LLM_REQUEST_TIMEOUT_MS` | Optional | — | — | Defaults `0` / `45000` (cap `2`) |
| `ORDER_SIMULATOR_ENABLED` / `ORDER_SIMULATOR_INTERVAL_MS` | Optional | — | — | Default `false` in `production` / `15000` |
| `NODE_ENV` / `LOG_LEVEL` | Recommended | Recommended | — | `production` / `info` |

---

## 4. Database Data Model

Original official dataset v1 IDs (`R001`–`R120`, `D0001`–`D3000`) and values are preserved unmodified in Neon `neondb` (`spice_level` `0..5`, `739` duplicate `(restaurant_id, name)` pairs, `9` closed restaurants, `8` raw prompt-injection descriptions).

```mermaid
erDiagram
    User ||--o| Cart : has_active
    User ||--o{ Order : places
    User ||--o{ OrderConfirmation : requests
    User ||--o{ HighValueApproval : grants
    User ||--o{ Conversation : owns
    Restaurant ||--|{ Dish : serves
    Cart ||--o{ CartItem : contains
    Cart }o--o| Restaurant : locked_to
    Dish ||--o{ CartItem : referenced_by
    Order }o--|| Restaurant : fulfilled_by
    Order ||--|{ OrderItem : snapshots
    Order ||--o{ OrderStatusEvent : logs
    OrderConfirmation ||--o| HighValueApproval : requires_when_gt_2000
    OrderConfirmation ||--o| Order : authorizes
    Conversation ||--o{ Message : contains
```

Core tables (`packages/database/prisma/schema.prisma`):
- **`users`**: `id`, `email` (unique), `password_hash` (bcrypt), `role` (`USER | EVAL`), `delivery_address`, `city`, `delivery_lat`, `delivery_lng`, `diet`, `allergens[]`, `default_budget` (hard limit in integer INR).
- **`restaurants`**: `id` (`R001`–`R120`), `name`, `city`, `cuisine`, `description` (raw untrusted dataset text), `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band`.
- **`dishes`**: `id` (`D0001`–`D3000`), `restaurant_id`, `name`, `veg_type`, `jain_friendly`, `spice_level` (`0..5`), `allergens[]`, `price` (integer INR), `prep_minutes`, `rating`. No unique constraint on `(restaurant_id, name)`.
- **`carts` / `cart_items`**: One active cart per user locked to one restaurant, monotonic `version`, row-locked via parameterized `SELECT ... FOR UPDATE`. Any mutation invalidates active confirmations & high-value approvals.
- **`order_confirmations`**: SHA-256 `token_hash` of 256-bit CSPRNG `cfm_...` ID, `user_id`, `cart_id`, `cart_version`, `cart_snapshot_hash`, `subtotal_inr`, `delivery_fee_inr` (`0`), `total_inr`, `eta_minutes`, `requires_high_value_approval`, `expires_at` (`+5 min`), `consumed_at`, `invalidated_at`.
- **`high_value_approvals`**: Separate SHA-256 `token_hash` of CSPRNG `hva_...` token bound to `user_id`, `confirmation_id`, `cart_version`, `total_inr`, and `cart_snapshot_hash`; atomically consumed alongside `order_confirmations` inside one PostgreSQL transaction.
- **`orders` / `order_items` / `order_status_events`**: Immutable item & price snapshots plus full status history (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, cancellable only in `PLACED`, `ACCEPTED`, `PREPARING`).
- **`conversations` / `messages`**: Per-user conversation history, sanitized tool-call traces, and server-side agent state metadata (confirmation IDs and `hva_...` tokens are stripped before SSE emission and UI responses).

**Seeding strategy:** `packages/database/prisma/seed.ts` runs bounded `createMany({ skipDuplicates: true })` batches (`50` restaurants/batch, `500` dishes/batch — 9 SQL statements total, restaurants before dishes), eliminating interactive-transaction `P2028` timeouts against remote Neon PostgreSQL.

---

## 5. Exact 8 MCP Tools (`POST /mcp`)

1. `search_restaurants` — Filter by city, cuisine, vegetarian, max price, min rating, max ETA, open status. Returns `data_notice` untrusted-data framing.
2. `get_menu` — Retrieve dishes for a restaurant with per-user safety flags (`is_safe_for_user`, `restriction_reasons`) and `data_notice`.
3. `add_to_cart` — Add/update/remove cart item via Commerce API (DB price authority, diet/allergen/closed/budget guardrails).
4. `view_cart` — Return authenticated user's cart with server-computed subtotal, `delivery_fee: 0`, total, and ETA.
5. `preview_order` — Revalidate all constraints, generate 5-minute single-use `confirmation_id`, indicate `requires_high_value_approval` if `total > ₹2,000`.
6. `place_order` — Validate & atomically consume `confirmation_id` (plus `high_value_approval_token` when `total > ₹2,000`) and create the order.
7. `track_order` — Return order status, timestamps, and status event timeline for the authenticated user.
8. `cancel_order` — Cancel only when current status is `PLACED`, `ACCEPTED`, or `PREPARING` (atomic DB status check).

---

## 6. LLM Orchestrator Reliability & Telemetry

Implemented in `apps/agent/src/llm/openai-compatible.adapter.ts`:
- **Provider-agnostic adapter:** Configured via `LLM_PROVIDER`, `LLM_MODEL`, `LLM_BASE_URL`, `LLM_API_KEY`. Zero hardcoded keys or silent mock fallbacks (`LLM_NOT_CONFIGURED` fails loudly when unset).
- **Per-request timeout:** `LLM_REQUEST_TIMEOUT_MS` (default `45,000`, env bounds `1,000..180,000`). Timeout returns `failureStage: 'TIMEOUT'`, `causeCode: 'REQUEST_TIMEOUT'`, HTTP `504`, `retryable: false`.
- **Safe failure classification & bounded retries:**
  - `HTTP 429`: retried up to `LLM_MAX_RETRIES_429` (default `0`, hard cap `3`), respecting `Retry-After` or bounded exponential backoff.
  - Provably pre-send connect codes only (`UND_ERR_CONNECT_TIMEOUT`, `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`): retried up to `LLM_MAX_RETRIES_CONNECT` (default `0`, hard cap `2`).
  - Ambiguous/post-send failures (`ECONNRESET`, `UND_ERR_SOCKET`, `UND_ERR_HEADERS_TIMEOUT`, `UND_ERR_BODY_TIMEOUT`, `ETIMEDOUT`, timeouts, caller aborts, HTTP `4xx` except `429`, `5xx`) are **never** retried.
- **No side-effect replay:** Retries occur strictly inside a single `completeTurn()` call. Prior MCP tool calls (including `cancel_order` and `place_order`) are never re-executed, and tool results plus opaque Gemini `extra_content` / `thought_signature` payloads are preserved verbatim.
- **Telemetry separation:** `pacingWaitMs` (inter-request `LLM_MIN_INTERVAL_MS` spacing), `retryWaitMs` (actual backoff/`Retry-After` wait only), and `retryCount` (actual retry attempts only) are tracked separately across adapter, SSE `message_complete`, and `evals/`.

---

## 7. Delivery ETA Formula

Shared in `packages/shared/src/eta.ts`:
- Haversine great-circle distance `distanceKm` between restaurant coordinates and authenticated user coordinates (city centroids for `/api/eval/token` users).
- Urban road factor `1.3` (`ETA_ROAD_FACTOR`), average speed `20 km/h` (`ETA_AVG_SPEED_KMH` = `3 min/km`).
- `travelMinutes = max(5, ceil(distanceKm * roadFactor * (60 / avgSpeedKmh)))`
- `ETA = prepMinutes + travelMinutes` (`max(prep_minutes)` across cart items for preview/cart; average dish prep for restaurant search).

---

## 8. Key Technical Trade-offs & Operational Limitations

| Decision | Chosen Option | Rationale / Trade-off |
|---|---|---|
| Agent hosting | In-process library (`apps/agent`) invoked by `apps/api`, calling `apps/mcp-server` via HTTP `/mcp` | Eliminates an extra deployed service/cold-start while strictly preserving MCP-only isolation (zero DB imports) |
| MCP transport | Stateless Streamable HTTP (`POST /mcp`) | Required by M3; works cleanly on Render without sticky sessions |
| Confirmation storage | PostgreSQL (`OrderConfirmation` + separate `HighValueApproval`, SHA-256 hashed) | Enables atomic single-use dual consumption and cart-version invalidation |
| Price model | Integer INR, `delivery_fee = 0` | Avoids float rounding bugs; dataset defines no delivery fee rules |
| Availability check | `is_open === true` | Dataset's 9 closed restaurants carry `open_hours: "10:00-23:00"` |
| Browser SSE | `fetch()` streaming with `Authorization` header | Avoids leaking JWTs in query strings (`EventSource` cannot send custom headers) |
| Rate limiting | Not implemented in Express middleware | Deferred to reverse proxy / WAF in production (documented in `docs/SECURITY_DESIGN.md`) |
| Render free tier | Separate `twiggy-genie-api` and `twiggy-genie-mcp` services | Free-tier cold starts may add wake latency after idle periods |

---

## 9. Detailed Design Documents

- [`docs/API_CONTRACTS.md`](docs/API_CONTRACTS.md)
- [`docs/SECURITY_DESIGN.md`](docs/SECURITY_DESIGN.md)
