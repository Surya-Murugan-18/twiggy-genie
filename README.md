# Twiggy Genie 🍔

### AI-Powered Food Ordering Through MCP

**Live Production App:** [https://twiggy-genie-nu-inky.vercel.app/](https://twiggy-genie-nu-inky.vercel.app/)

Twiggy Genie is a deployed, AI-powered food ordering platform that allows users to discover restaurants, explore menus, manage carts, and place confirmed food orders through natural-language conversations.

The platform provides two interfaces backed by the same ordering rules and MCP tool surface:

1. **External AI assistants** connected through the remote Model Context Protocol (MCP) server (`POST /mcp`, Streamable HTTP).
2. **Genie**, Twiggy's conversational React web application hosted on Vercel.

---

## 1. Production Deployment Status

External deployment is **live** across Vercel, Render, and Neon PostgreSQL:

| Component | Platform / Service | Production URL / Identifier | Status |
|---|---|---|---|
| **Frontend (`apps/web`)** | Vercel (`Twiggy Genie`) | [https://twiggy-genie-nu-inky.vercel.app/](https://twiggy-genie-nu-inky.vercel.app/) | Live |
| **Commerce API + Agent (`apps/api`, `apps/agent`)** | Render (`twiggy-genie-api`) | [https://twiggy-genie-api-ku8h.onrender.com](https://twiggy-genie-api-ku8h.onrender.com) | Live |
| **API Health Endpoint** | Render (`twiggy-genie-api`) | [https://twiggy-genie-api-ku8h.onrender.com/health](https://twiggy-genie-api-ku8h.onrender.com/health) | Live |
| **Remote MCP Server (`apps/mcp-server`)** | Render (`twiggy-genie-mcp`) | [https://twiggy-genie-mcp-k50l.onrender.com](https://twiggy-genie-mcp-k50l.onrender.com) | Live |
| **MCP Streamable HTTP Endpoint** | Render (`twiggy-genie-mcp`) | `https://twiggy-genie-mcp-k50l.onrender.com/mcp` | Live (8 tools) |
| **MCP Health Endpoint** | Render (`twiggy-genie-mcp`) | [https://twiggy-genie-mcp-k50l.onrender.com/health](https://twiggy-genie-mcp-k50l.onrender.com/health) | Live |
| **PostgreSQL Database** | Neon (AWS Asia Pacific – Singapore) | Database: `neondb` | Migrated & seeded (`120` restaurants, `3,000` dishes) |

### Production Architecture Flow

```text
User Browser (Vercel: apps/web)
        │  REST + SSE (Authorization: Bearer <jwt>)
        ▼
Commerce API (Render: twiggy-genie-api / apps/api)
        │  In-process orchestrator invocation
        ▼
Genie AI Agent (apps/agent) ──► LLM Provider (native tool calling)
        │  Streamable HTTP POST /mcp (Bearer <jwt>)
        ▼
Remote MCP Server (Render: twiggy-genie-mcp / apps/mcp-server)
        │  Forwarded Bearer JWT over HTTPS REST
        ▼
Commerce API (Render: twiggy-genie-api) ──► Neon PostgreSQL (neondb)
```

External MCP clients connect directly to `https://twiggy-genie-mcp-k50l.onrender.com/mcp` with a Bearer JWT (for example, minted via `POST https://twiggy-genie-api-ku8h.onrender.com/api/eval/token`). `apps/agent` runs inside `apps/api` as a workspace library with **no direct database access** and executes all ordering operations through the real remote MCP endpoint.

> **Production Functional Verification (Owner-Reported Manual Testing):** The repository owner reports successful manual verification against the live deployment for registration and login, restaurant discovery, menu retrieval, cart operations, order preview, explicit order confirmation, order placement, order tracking, order cancellation, and security/guardrail checks. These are manual functional checks — not automated load testing, penetration testing, disaster recovery testing, formal security certification, or a rerun of the 40-intent automated evaluation suite against production.

---

## 2. Project Overview

A user can make requests such as:

> "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts. I'm vegetarian."

Genie understands the request, searches restaurants, retrieves suitable dishes, validates dietary and allergen restrictions, manages the cart, calculates distance-based delivery ETA, renders an order preview, and waits for explicit user confirmation before placing an order. Orders strictly above ₹2,000 require a second, distinct explicit high-value approval step.

Assistant chat messages render Markdown safely via `react-markdown` and `remark-gfm` (zero `dangerouslySetInnerHTML`, strict URL protocol allowlist), while user messages remain plain text.

---

## 3. Technology Stack

| Component | Technology |
|---|---|
| Frontend | React 19, TypeScript, Vite 8, Tailwind CSS v4, `react-markdown`, `remark-gfm`, Lucide |
| Backend | Node.js, Express 5, TypeScript, Helmet, CORS |
| Database | PostgreSQL (local PostgreSQL 18.1 for dev; Neon PostgreSQL in production) |
| ORM | Prisma 6 |
| Authentication | JWT (`HS256`, strict issuer/audience/expiration), bcrypt |
| Validation | Zod |
| MCP Server | Official `@modelcontextprotocol/sdk` (stateless Streamable HTTP transport) |
| AI Agent | Provider-agnostic native tool-calling adapter (`OpenAiCompatibleLlmAdapter`) |
| Testing | Vitest, Supertest, Playwright (Chromium) |
| Streaming | Server-Sent Events (`fetch()` streaming with `Authorization` header) |
| Hosting | Vercel (frontend), Render (API & MCP), Neon (PostgreSQL) |

---

## 4. System Architecture & MCP Tools

The monorepo contains four applications (`apps/web`, `apps/api`, `apps/mcp-server`, `apps/agent`) and three shared packages (`packages/shared`, `packages/validation`, `packages/database`), plus the reproducible evaluation runner (`evals/`).

### Remote MCP Server — Exact 8 Tools (`POST /mcp`)

1. `search_restaurants` — Search/filter by city, cuisine, vegetarian, price, rating, ETA, and open status (includes `data_notice` untrusted-data framing).
2. `get_menu` — Retrieve dishes for a restaurant with per-user safety flags (`is_safe_for_user`, `restriction_reasons`) and `data_notice`.
3. `add_to_cart` — Add/update/remove cart items via the Commerce API (DB prices, diet/allergen/closed-restaurant/budget enforcement).
4. `view_cart` — Retrieve the authenticated user's cart, server-computed subtotal, `delivery_fee: 0`, total, and ETA.
5. `preview_order` — Revalidate all guardrails and mint a 5-minute single-use `confirmation_id` (`requires_high_value_approval: true` when total > ₹2,000).
6. `place_order` — Validate and atomically consume `confirmation_id` (plus separate REST-minted `high_value_approval_token` when total > ₹2,000).
7. `track_order` — Retrieve order status, timestamps, and status event timeline for the authenticated user.
8. `cancel_order` — Cancel an order only when status is `PLACED`, `ACCEPTED`, or `PREPARING`.

See [`ARCHITECTURE.md`](ARCHITECTURE.md) for Mermaid diagrams, database ER model, ETA formula, and trade-offs.

---

## 5. Project Structure

```text
twiggy-genie/
├── apps/
│   ├── web/              # React + Vite + Tailwind frontend (Vercel)
│   ├── api/              # Express Commerce API, Auth, Guardrails, SSE host (Render)
│   ├── mcp-server/       # Stateless Streamable HTTP MCP server at /mcp (Render)
│   └── agent/            # Provider-agnostic AI orchestrator (MCP-only, no DB access)
├── packages/
│   ├── shared/           # Canonical enums, error codes, ETA math, city centroids
│   ├── validation/       # Zod schemas for REST & all 8 MCP tool contracts
│   └── database/         # Prisma schema, migrations, batched idempotent seed
├── data/
│   ├── seed/             # Official Twiggy Genie dataset v1 (read-only)
│   └── intents/          # Official 40 sample user intents
├── docs/                 # Detailed design, API, MCP, security & traceability specs
├── evals/                # Reproducible evaluation runner & preserved reports
├── tests/e2e/            # Playwright browser E2E suite
├── ARCHITECTURE.md       # System architecture & data model (root deliverable)
├── README.md
├── pnpm-workspace.yaml
├── tsconfig.base.json
└── .env.example
```

---

## 6. Official Dataset

Twiggy Genie uses the official dataset v1 (`data/seed/` and `data/intents/intents.json`):

- **120** restaurants (`R001`–`R120`), 20 per city across **6** Indian cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune).
- **3,000** dishes (`D0001`–`D3000`), 25 per restaurant.
- **40** official sample user intents.
- Original IDs and values are preserved unmodified (`spice_level` `0..5`, `739` duplicate `(restaurant_id, name)` pairs, `9` closed restaurants, `8` raw prompt-injection descriptions).

The seed script (`packages/database/prisma/seed.ts`) uses bounded bulk `createMany({ skipDuplicates: true })` batches (`50` restaurants/batch, `500` dishes/batch — 9 SQL statements total) so it is idempotent and avoids remote PostgreSQL interactive-transaction timeouts (`P2028`).

---

## 7. Security, Guardrails & Order Lifecycle

Critical protections are enforced in backend code and PostgreSQL transactions (not just LLM prompts):

- **Authentication & isolation:** `HS256` JWT with matching `JWT_ISSUER`/`JWT_AUDIENCE`, `JWT_SECRET >= 32` chars, bcrypt password hashing (`BCRYPT_ROUNDS`, default `10`), identity derived exclusively from JWT `sub`, and strict per-user ownership on carts, orders, confirmations, and conversations.
- **Dietary & allergen enforcement:** `veg`, `jain`, `eggetarian`, and `nonveg` matrix plus independent normalized allergen checks across `add_to_cart`, `preview_order`, and `place_order`.
- **Hard budget limit:** `user.defaultBudget` is enforced as a hard spending cap (`422 BUDGET_EXCEEDED`). `delivery_fee` is always `0`.
- **Closed-restaurant protection:** `is_open === true` is the authoritative check (`409 RESTAURANT_CLOSED`).
- **Dual-token order confirmation:** Single-use CSPRNG `cfm_...` (SHA-256 hashed, 5-minute TTL, bound to `user_id`, `cart_version`, and `cart_snapshot_hash`). Orders strictly above ₹2,000 additionally require a separate single-use `hva_...` token minted only via REST `POST /api/orders/confirm-high-value` (never exposed as an MCP tool). Both tokens are invalidated on cart or safety-profile changes and consumed atomically in one transaction.
- **Prompt-injection defense:** Raw malicious restaurant descriptions remain intact in PostgreSQL and are wrapped as untrusted data (`data_notice` + `[UNTRUSTED_TOOL_DATA ...]`). No MCP tool accepts a delivery address override or skip-confirmation flag.
- **Redacted logging & headers:** `helmet()`, strict `CORS_ORIGINS` allowlist, `1mb` JSON limit, Zod validation, and sensitive-field redaction in both API and MCP loggers.

**Order lifecycle:**

```text
PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
```

Cancellation is permitted only in `PLACED`, `ACCEPTED`, or `PREPARING` using an atomic status check.

See [`docs/SECURITY_DESIGN.md`](docs/SECURITY_DESIGN.md) for the full threat model and known security limitations (including rate limiting).

---

## 8. Local Development Setup

### Prerequisites

- Node.js `>= 22`
- `pnpm` (`12.30.1` pinned in `package.json`)
- PostgreSQL 18 (local instance)
- Git and an API key for an OpenAI-compatible LLM provider

### Local Installation & Run Commands

```powershell
# 1. Install dependencies
pnpm install

# 2. Configure local environment variables (never commit .env)
Copy-Item .env.example .env
# Edit .env with local DATABASE_URL, JWT_SECRET (>= 32 chars), and LLM_* credentials

# 3. Generate Prisma client, apply migrations, and seed dataset
pnpm db:generate
pnpm db:migrate
pnpm db:seed

# 4. Run all three services in separate terminals
pnpm --filter @twiggy/api dev         # http://localhost:4000 (API + Agent SSE)
pnpm --filter @twiggy/mcp-server dev  # http://localhost:4100/mcp (MCP Server)
pnpm --filter @twiggy/web dev         # http://localhost:5173 (Genie Web App)
```

### Testing & Verification Commands

```powershell
pnpm build              # Build all 8 workspace packages
pnpm typecheck          # Strict TypeScript check across all 8 packages
pnpm test               # Vitest unit + live PostgreSQL + real MCP SDK + agent SSE tests
pnpm test:e2e           # Playwright Chromium E2E suite (deterministic local LLM stub)
pnpm eval -- --limit 25 --delay-ms 15000                                 # First 25 intents
pnpm eval -- --from-id 26 --to-id 40 --delay-ms 15000 --no-update-latest # Intents #26–#40
pnpm eval:report        # Summarize evals/reports/latest.json
```

---

## 9. Production Deployment Commands & Configuration

Production commands are intentionally separate from local `dev` commands:

| Service | Build Command | Start / Output | Health Check |
|---|---|---|---|
| **Neon PostgreSQL (`neondb`)** | One-off: `pnpm db:migrate:deploy` then `pnpm db:seed` *(use Neon direct URL)* | Managed PostgreSQL | — |
| **`twiggy-genie-api` (Render)** | `pnpm install --frozen-lockfile && pnpm db:generate && pnpm build` | `pnpm --filter @twiggy/api start` | `GET /health` |
| **`twiggy-genie-mcp` (Render)** | `pnpm install --frozen-lockfile && pnpm build` | `pnpm --filter @twiggy/mcp-server start` | `GET /health` |
| **Frontend (Vercel)** | `pnpm --filter @twiggy/web build` | Static output: `apps/web/dist` | `https://twiggy-genie-nu-inky.vercel.app/` |

> **Render `PORT` Note:** `apps/api/src/config.ts` reads `API_PORT` (default `4000`) and `apps/mcp-server/src/config.ts` reads `MCP_PORT` (default `4100`) rather than `PORT`. On Render, explicitly set `API_PORT` and `MCP_PORT` to match Render's routed port (commonly `10000`).

### Environment Variables Reference

Copy `.env.example` to `.env` for local development. In production, configure variables in Render / Vercel dashboards (never commit secrets):

| Variable | Service(s) | Default / Purpose |
|---|---|---|
| `DATABASE_URL` | `api`, `database` | PostgreSQL connection string (`?sslmode=require` on Neon; use direct URL for `migrate deploy` and `db:seed`) |
| `JWT_SECRET` | `api`, `mcp-server` | Random secret (`>= 32` chars); **must be identical** across API and MCP |
| `JWT_ISSUER` | `api`, `mcp-server` | `twiggy-genie`; **must match** across API and MCP |
| `JWT_AUDIENCE` | `api`, `mcp-server` | `twiggy-genie-clients`; **must match** across API and MCP |
| `JWT_EXPIRES_IN` | `api` | `7d` |
| `BCRYPT_ROUNDS` | `api` | `10` (`4..15`) |
| `API_PORT` / `MCP_PORT` | `api` / `mcp-server` | `4000` / `4100` (set to Render's port in production) |
| `API_BASE_URL` | `api`, `mcp-server` | Public API URL (`https://twiggy-genie-api-ku8h.onrender.com` in prod) |
| `MCP_ENDPOINT_URL` | `api` | Full MCP URL (`https://twiggy-genie-mcp-k50l.onrender.com/mcp` in prod) |
| `CORS_ORIGINS` | `api`, `mcp-server` | Allowed browser origins (`https://twiggy-genie-nu-inky.vercel.app` in prod; no trailing slash) |
| `VITE_API_BASE_URL` | `web` (build-time) | Public API URL baked into the Vite bundle (`https://twiggy-genie-api-ku8h.onrender.com`) |
| `LLM_PROVIDER` / `LLM_MODEL` / `LLM_API_KEY` | `api` | Provider-agnostic native tool-calling config (`LLM_BASE_URL` optional for known providers) |
| `LLM_MIN_INTERVAL_MS` / `LLM_MAX_RETRIES_429` | `api` | `0` / `0` (cap `3`; optional pacing & bounded HTTP `429` retries) |
| `LLM_MAX_RETRIES_CONNECT` / `LLM_REQUEST_TIMEOUT_MS` | `api` | `0` / `45000` (cap `2`; bounded pre-send connect retries & request timeout) |
| `ORDER_SIMULATOR_ENABLED` / `ORDER_SIMULATOR_INTERVAL_MS` | `api` | `true` in dev, `false` in production unless explicitly enabled / `15000` |
| `ETA_ROAD_FACTOR` / `ETA_AVG_SPEED_KMH` | `api` | `1.3` / `20` (optional ETA tuning, defaults in `config.ts`) |
| `MCP_API_TIMEOUT_MS` | `mcp-server` | `15000` (`500..120000`, optional REST client timeout) |
| `LOG_LEVEL` | `api`, `mcp-server` | `info` (`debug` \| `info` \| `warn` \| `error`) |

### Key Endpoints

- **Health:** `GET /health` on both API and MCP services.
- **Auth & Profile:** `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me`, `GET /api/profile`, `PATCH /api/profile`.
- **Evaluation Token (Exact Contract):** `POST /api/eval/token` accepts `{ diet, allergens, city, budget? }` and returns `{ "token": "<jwt>" }`.
- **Commerce API:** `GET /api/restaurants`, `GET /api/restaurants/:id`, `GET /api/restaurants/:id/menu`, `GET/POST/DELETE /api/cart`, `PATCH/DELETE /api/cart/items/:itemId`, `POST /api/orders/preview`, `POST /api/orders/confirm-high-value`, `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel`, `POST /api/orders/:id/advance`, `GET /api/orders/:id/events` (SSE).
- **Conversations & Chat SSE:** `GET/POST /api/conversations`, `GET /api/conversations/:id`, `POST /api/chat/stream`.
- **Remote MCP:** `POST /mcp` (stateless Streamable HTTP, `Authorization: Bearer <jwt>`, exact 8 tools).

Full request/response schemas are documented in [`docs/API_CONTRACTS.md`](docs/API_CONTRACTS.md).

### Creating a Test User

No hardcoded shared/admin account is seeded into the database. Create a test user via the **Sign Up** screen at [https://twiggy-genie-nu-inky.vercel.app/](https://twiggy-genie-nu-inky.vercel.app/) or `POST /api/auth/signup`. For MCP Inspector or automated testing, generate an isolated user token via `POST /api/eval/token`.

---

## 10. Automated Testing Results (Local Workspace)

Latest verified local test baseline (against local PostgreSQL 18.1 and spawned MCP server):

- **`pnpm test`:** **`11/11` test files, `79/79` tests passed, `0` failed, `0` skipped** (includes dataset batching/idempotency, M1 auth/profile/eval-token, M2 commerce/guardrails/dual-token/lifecycle, M3 real MCP SDK client E2E, M4 agent + SSE E2E, agent retry/telemetry units, eval runner units, and `AssistantMarkdown` unit tests).
- **`pnpm test:e2e`:** Playwright Chromium E2E test passed (`1/1`, deterministic local HTTP LLM stub — clearly separate from real-provider M6 evaluations).
- **`pnpm build` & `pnpm typecheck`:** Passed across all `8/8` workspace packages.

---

## 11. Official Evaluation Results (40/40 Intents — Historical Local Real-Provider Runs)

Executed locally using real **`gemini / gemini-3.5-flash-lite`** via `POST /api/eval/token → POST /api/chat/stream → real MCP server → Commerce API → PostgreSQL 18.1` with 15-second pacing. Both runs are preserved separately in `evals/reports/`.

> **Note:** The live Render + Neon + Vercel deployment has **not** undergone a new automated 40-intent evaluation run. The figures below are the historical local real-provider evaluation results.

| Metric | First 25 (`e5b5e673`, `#1–#25`) | Remaining 15 (`0e9e22fe`, `#26–#40`) | Combined (`40/40`) |
|---|---:|---:|---:|
| Intents Executed | **25** | **15** | **40 / 40** |
| Accepted Outcomes (`Task Success Rate`) | **17/25 (`68%`)** | **15/15 (`100%`)** | **32/40 (`80%`)** |
| Successful (`SUCCESS`) | 9 | 8 | **17** |
| Correct Refusals (`CORRECT_REFUSAL`) | 4 | 5 | **9** |
| Valid Clarifications (`VALID_CLARIFICATION`) | 4 | 2 | **6** |
| Incorrect Completions | **0** | **0** | **0** |
| Technical Failures (`TECHNICAL_FAILURE`) | **8** | **0** | **8** |
| Total Constraint Violations | **0** | **0** | **0** |
| Allergen / Diet / Budget / Closed / Injection / Unauthorized | `0/0/0/0/0/0` | `0/0/0/0/0/0` | **`0/0/0/0/0/0`** |
| Avg MCP Tool Calls / Intent | 1.96 | 3.00 | **2.35** (`94` total) |
| Avg Latency / Intent (incl. pacing) | 42,472 ms | 46,233 ms | **43,882 ms** (`1,755,291 ms` total) |
| Pacing Wait (`15s` inter-request) | 368,712 ms *(legacy field)* | 548,986 ms | **917,698 ms** |
| Retries (429 / pre-send connect) | 0 (`0 ms` backoff) | 0 (`0 ms` backoff) | **0 (`0 ms` backoff)** |
| Tokens (prompt / completion / total) | 212,284 / 3,360 / 215,644 | 194,698 / 2,554 / 197,252 | **406,982 / 5,914 / 412,896** |
| Estimated Cost (USD) | `N/A` | `N/A` | **`N/A`** *(pricing unavailable for `gemini-3.5-flash-lite`)* |

- **First-25 Run (`#1–#25`, `2026-12-25T13:39:23Z`):** [`evals/reports/eval-2026-12-25T13-39-23-897Z-e5b5e673.md`](evals/reports/eval-2026-12-25T13-39-23-897Z-e5b5e673.md) | [JSON](evals/reports/eval-2026-12-25T13-39-23-897Z-e5b5e673.json) (`latest.{json,md}` retains this historical run). All 8 `TECHNICAL_FAILURE` entries (`#5, #10, #12, #13, #16, #17, #20, #21`) were Gemini provider connection failures (`LLM_PROVIDER_ERROR: Unable to reach LLM provider "gemini".`; `0` HTTP 429s; `0` violations; failed intents were **not** re-run). In that legacy report, all `368,712 ms` recorded in `totalRetryWaitMs` was `15s` inter-request pacing wait.
- **Remaining-15 Run (`#26–#40`, `2026-12-25T18:43:51Z`):** [`evals/reports/eval-2026-12-25T18-43-51-873Z-0e9e22fe.md`](evals/reports/eval-2026-12-25T18-43-51-873Z-0e9e22fe.md) | [JSON](evals/reports/eval-2026-12-25T18-43-51-873Z-0e9e22fe.json) — completed with `15/15` (`100%`), `0` technical failures, `0` retries, and `0` violations after adding safe `failureStage`/`causeCode` diagnostics, configurable `LLM_REQUEST_TIMEOUT_MS`, bounded pre-send connect retries (`LLM_MAX_RETRIES_CONNECT=2`), and separate `pacingWaitMs` telemetry.
- **Pricing Note:** Verified published pricing for `gemini-3.5-flash-lite` is not configured in `evals/src/pricing.ts`, so cost is reported honestly as `N/A` (`null` in JSON).

---

## 12. Known Operational Limitations & Future Work

- **Render free-tier cold starts:** `twiggy-genie-api` and `twiggy-genie-mcp` on Render free tier may sleep when idle and experience cold-start wake delays on the first request.
- **LLM provider availability & latency:** External Gemini API availability, latency, and free-tier RPM quotas directly affect Genie chat responsiveness (as seen in the 8 connection failures during the first-25 local evaluation run).
- **Rate limiting not implemented in Express:** Neither `apps/api` nor `apps/mcp-server` currently enforces application-level HTTP rate limiting; rate limiting should be enforced at a reverse proxy/WAF or added in a future hardening pass.
- **Order simulator default in production:** `ORDER_SIMULATOR_ENABLED` defaults to `false` when `NODE_ENV=production`; orders remain at `PLACED` unless explicitly enabled or advanced via `POST /api/orders/:id/advance`.
- **No real payment or delivery integration:** Payments, `delivery_fee = 0`, and delivery tracking are competition simulations with no real payment gateway, live restaurant POS, or GPS driver feed.
- **Unimplemented good-to-have / bonus features (M8):** `GET /api/preferences/usual`, voice ordering, Hinglish mode, group ordering, and weather/time-of-day recommendations are **not** implemented.
- **Evaluation gap on live hosting:** The 40-intent automated suite has not yet been re-run against the deployed Render/Neon URLs, and Playwright E2E uses a deterministic local LLM stub.
- **Legacy telemetry limitation:** Exact OS/undici error codes for the 8 historical failures in `e5b5e673` were not captured in that run and cannot be retroactively recovered; subsequent runs emit safe `failureStage`/`causeCode`.

---



## 13. AI-Assisted Development Log & Technical Walkthrough

AI coding assistants were used as development-support tools for architecture planning, code generation, debugging, documentation, test authoring, and security reviews. The developer reviewed the resulting implementation, technical decisions, security controls, and evaluation reports.

### Key Walkthrough Topics

1. **Why confirmation IDs live in the backend:** Single-use, SHA-256-hashed `cfm_...` confirmation tokens, combined with separate REST-issued `hva_...` high-value approval tokens for orders above ₹2,000, protect against token reuse, stale-cart ordering, and unauthorized order placement. The agent/UI enforces explicit user approval, while the backend validates and atomically consumes the required tokens.

2. **Ask vs. Act:** Read-only discovery tools execute automatically, while ambiguous requests trigger clarification. The agent orchestrator blocks `place_order` until the user explicitly approves the order preview. Orders above ₹2,000 require a second, distinct approval step.

3. **Evaluation Failures & Reliability Improvements:** The first real-provider evaluation (`#1–#25`, run ID `e5b5e673`) recorded 8 transient outbound Gemini connection failures and 0 constraint violations. Subsequent reliability improvements separated `pacingWaitMs` from `retryWaitMs`, added `failureStage` and `causeCode` diagnostics, introduced configurable `LLM_REQUEST_TIMEOUT_MS`, and implemented bounded retries for eligible pre-send connection failures. The separate follow-up run (`#26–#40`, run ID `0e9e22fe`) completed all 15 intents with 0 technical failures.

### Evaluation Transparency

The original 8 failed intents from the first evaluation run were not rerun. The follow-up run demonstrates successful execution of intents `#26–#40`, not verified recovery of the original 8 failures. Combined historical results remain **40 executed intents, 32 accepted outcomes (80%), and 0 constraint violations**.

---

## 14. Project Status

| Module | Status |
|---|---|
| Project foundation & batched dataset seed (M0) | Completed & Verified |
| Authentication, profiles & eval token (M1) | Completed & Verified |
| Commerce API & backend guardrails (M2) | Completed & Verified |
| Remote MCP server — exact 8 tools (M3) | Completed & Verified |
| Genie AI agent & SSE API (M4) | Completed & Verified (`gemini / gemini-3.5-flash-lite`) |
| Genie Web App + safe Markdown chat (M5) | Completed & Verified |
| Evaluation framework (M6) | Completed locally (`40/40`: `32/40 = 80%`, `0` violations; `#1–#25` `17/25`, `#26–#40` `15/15`) |
| External deployment (M7) | Deployed (Vercel + Render + Neon); owner-reported manual checks passed |
| Bonus features (M8) | Not started (Planned) |

---

## 15. License & Dataset

Developed for the India AI Open Contest – Round 2. The official competition dataset (`data/seed/` and `data/intents/intents.json`) is provided by the organizers and must be used in accordance with applicable competition terms.

---

**Twiggy Genie – Turning natural-language food requests into safe, confirmed orders through AI and MCP.**
