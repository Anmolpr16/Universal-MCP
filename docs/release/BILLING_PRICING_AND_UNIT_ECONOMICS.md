# MARCO-POLIT — Transparent Billing Catalogue, Gateway Readiness & Unit Economics

**Release Stage Note:** Live commercial payment collection is currently **DISABLED** (`feature.live_billing.enabled = false` in `server/feature-flags.ts`). Only the sandbox billing ledger, quota limits, seat allocator, and HMAC webhook state machine are active for testing.

---

## 1. Public Plan Catalogue & Exact Fair-Use Terms (Part 7.1)

No plan uses false "unlimited" claims. Every quota below matches `plans` in `server/db.ts` and `PLAN_COMMERCIAL_TERMS` in `server/billing.ts`.

| Plan | Monthly Price (USD) | Annual Pricing | Taxes / GST | Workspaces & Users | Integrations & AI Providers | MCP Sessions | Monthly Tool Execution Cap | Storage Allowance | Support Level | Team & Enterprise Features | Overage Policy | Cancellation Policy |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Free** (`Free Foundation`) | `$0` | N/A | None | 1 Personal workspace; 1 user | Up to `3` connected apps; BYO AI API keys | `2` active | `250` runs/mo | `50 MB` | Self-service Help Centre (no SLA) | None | Hard stop at 250 runs/mo; zero auto-charges | Export JSON or delete account anytime in Account Settings |
| **Plus** (`Plus Individual`) | `$24` | Not enabled pre-GA | Applicable GST/VAT added at live checkout | 1 paid seat; Personal + Org trial | Up to `15` connected apps; up to 4 AI providers (BYO key) | `10` active | `5,000` runs/mo | `1,024 MB` | Email support (business hours once GA) | Individual usage only | Hard stop at 5,000 runs/mo; zero hidden charges | Cancel anytime before renewal; 7-day failed-payment grace period |
| **Team** (`Team Workspace`) | `$99` | Not enabled pre-GA | Applicable GST/VAT added at live checkout | Organization workspace; `5` included seats | Up to `50` connected apps; shared Org Vault keys | `50` active | `25,000` runs/mo | `10,240 MB` | Priority email support (once GA) | 7-role RBAC, seat allocation, shared workflows & approvals | `$15/mo` per extra seat; hard stop at 25,000 runs/mo | Cancel anytime before renewal; 7-day failed-payment grace period |
| **Enterprise** (`Enterprise Control`) | `$399` | Custom annual contract (GA only) | GST/VAT/withholding via invoice | Multi-team Org workspaces; `25` included seats | Up to `250` connected apps; custom HTTPS AI gateways | `250` active | `250,000` runs/mo | `102,400 MB` | Dedicated escalation contact & DPA (GA only) | Full RBAC, write approvals, retention (`7–3,650` days) | `$15/mo` per extra seat; hard cap at `250,000` runs/mo unless contracted | Contract terms or 30-day notice; JSON export retained |

---

## 2. Independent Customer Billing & Security Isolation (Parts 7.2 & 7.3)

- **Tenant Billing Separation:** `billing_accounts` (`workspace_id UNIQUE`), `subscriptions` (`workspace_id UNIQUE`), `invoices`, and `seat_allocations` are strictly keyed by `workspace_id`. Every billing route calls `enforceWorkspaceTenant(req, workspaceId, 'billing:read' | 'billing:manage')`, verified in `tests/billing.test.ts` (including cross-tenant `403` denial checks).
- **Atomic Concurrency & Idempotency:**
  - Checkout sessions require `idempotency_key` (`UNIQUE` in DB; prevents duplicate invoices on network retries).
  - Seat allocations run inside `BEGIN IMMEDIATE` SQLite transactions (`withTransaction`) checking active member status and `COUNT(*) < purchased_seats` (`409 SEAT_LIMIT_REACHED` on race).
- **Payment Provider Selection Criteria (Before Stage 4 GA):**
  - Evaluate **Razorpay** (strong India UPI/Cards/GST e-invoicing), **Stripe** (global multi-currency & Billing Portal), or a **Merchant of Record** (Paddle / Lemon Squeezy, which handles global VAT/GST remittance automatically for lean teams).
  - **Mandatory Payment Security Rules:** MARCO-POLIT must **never** collect, process, or store raw credit/debit card numbers, CVVs, or UPI PINs; always redirect to provider-hosted Checkout (SAQ-A scope), verify webhook HMAC signatures on raw request bytes (`processVerifiedWebhook`), and enforce HTTPS + replay protection.

---

## 3. Sandbox & Production Test Coverage Status (Part 7.4)

- **Verified via Automated Sandbox Tests (`tests/billing.test.ts`):**
  - Independent concurrent multi-customer checkouts (`50` concurrent distinct customers)
  - Idempotent checkout replay protection
  - Cryptographic webhook signature rejection (`401`) & event-ID replay deduplication
  - Stale out-of-order webhook rejection
  - Payment success, renewal (`current_period_end` advance + clearing `grace_until`), failure (`grace_period`), downgrade, cancellation (`canceled`), refund (`charge.refunded` -> reverts to `free`/1 seat & marks invoice `refunded`), chargeback dispute (`charge.disputed` -> `past_due`), atomic concurrent seat races, seat release (`DELETE /billing/seats/:userId`), and cross-tenant `403` checks.
- **Not Yet Executed (Requires Live Payment Gateway Integration):** Real payment-provider sandbox checkout redirect, automated GST/VAT invoice PDF generation, live dunning emails, and real card 3DS / UPI webhook settlement.

---

## 4. Unit Economics & Margin Guardrails (Part 7.5)

- **AI Token Cost Structure:** By design, MARCO-POLIT uses **Bring-Your-Own-API-Key (BYO-Key)** for Gemini, OpenAI, Anthropic, and custom LLM endpoints stored in `MARCO-POLIT Vault`, so heavy AI token spend flows directly to the customer's own model provider account rather than eroding MARCO-POLIT's gross margin.
- **MARCO-POLIT-Absorbed Costs per Active Paying Workspace (Estimated Variables to Populate with Live Cloud Invoices):**
  - Managed PostgreSQL + Redis + API compute (amortized per workspace)
  - S3/GCS document & backup storage (`100 MB` to `100 GB` tiers)
  - Transactional email (`auth`, `invites`, `billing`)
  - Payment gateway fees (`~2.0%–2.9% + fixed fee` domestically, `~4%–5%` cross-border/MoR) + applicable GST/VAT
  - Refund/chargeback dispute fees (`$15` typical chargeback fee)
- **Abuse & Heavy-User Loss Prevention:**
  - Hard monthly execution caps (`250` / `5,000` / `25,000` / `250,000`) enforced in `executeWorkspaceTool` prevent unbounded server compute/egress bandwidth abuse.
  - Response size truncated at `64 KB`, HTTP timeout capped at `15s`, and payload limit capped at `256 KB`.
  - If server-sponsored AI credits are ever bundled in a future plan tier, each credit pool must carry a hard dollar cost ceiling (e.g., max 25% of subscription MRR) enforced before inference execution.
