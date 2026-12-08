# MARCO-POLIT — Production Infrastructure, DNS & Deployment Runbook

**Status:** Pre-Production Blueprint (Requires Cloud Provisioning Before Stage 2/3/4)

---

## 1. Environment Separation

Never share credentials, databases, storage buckets, or customer data across environments:

| Environment | Purpose | Database | Vault KEK | Billing Mode |
| :--- | :--- | :--- | :--- | :--- |
| **Local Development** | Feature engineering & unit tests | Local SQLite (`./data/marco-polit.db`) or local Postgres | Dev-only `ONE_VAULT_MASTER_KEY` | Sandbox webhook only |
| **Automated CI Test** | PR gates (`tsc`, `vite build`, `node:test`, `bun audit`) | Ephemeral `:memory:` SQLite + ephemeral CI Postgres | Ephemeral test key | Ephemeral HMAC test secret |
| **Staging** | Release validation, `k6` load tests, migration rehearsals | Managed PostgreSQL (staging) + Redis (staging) | Staging KMS key | Stripe/Razorpay Test Mode |
| **Production** | Live customer traffic | Managed PostgreSQL 16+ HA + PgBouncer + Read Replica | Production Cloud KMS + HSM | Live Stripe/Razorpay Account |

---

## 2. Suggested Domain & DNS Architecture

*(Note: Verify actual domain ownership and availability; none of these subdomains are assumed to be registered or live yet.)*

| Subdomain | Role | Security & Routing Notes |
| :--- | :--- | :--- |
| `www.<domain>` | Public marketing & docs landing site | CDN + static/SSR edge, no session cookies required |
| `app.<domain>` | Authenticated MARCO-POLIT Console SPA | HTTPS only, HSTS, strict CSP/frame policy |
| `api.<domain>` | Backend REST API (`/api/v1/*`) | TLS termination at Load Balancer, restricted `Origin` allowlist (`app.<domain>`) |
| `mcp.<domain>` | Remote MCP Streamable HTTP Gateway | Accepts scoped `Authorization: Bearer one_pat_*` only; no cookie auth needed |
| `docs.<domain>` | Public API & integration documentation | Static CDN |
| `status.<domain>` | Independent external status page | Hosted off-cluster so outages remain visible |
| `support.<domain>` | Customer support & privacy requests portal | Authenticated ticketing / support email |

### Mandatory Email & Registrar Hardening
- **SPF (`TXT`):** Authorize only your production transactional email provider (e.g., SES / Postmark / Resend) and `-all` hard fail.
- **DKIM (`CNAME`/`TXT`):** Enable 2048-bit DKIM signing for verification, reset, and billing emails.
- **DMARC (`TXT` at `_dmarc.<domain>`):** Start with `p=quarantine`, progress to `p=reject`, with `rua=` aggregate reporting enabled.
- **Registrar Security:** Restrict registrar admin access to hardware-key MFA accounts, enable registrar lock / transfer lock, enable auto-renewal, and store registrar recovery codes offline.

---

## 3. HTTPS, Transport Security & Secrets Checklist

- Valid TLS 1.2/1.3 certificates with automated ACME / managed renewal and expiration alerts (< 21 days).
- Enforce HTTPS redirect (`HTTP -> HTTPS`) at the edge load balancer; enable `Strict-Transport-Security: max-age=31536000; includeSubDomains` (already emitted by `server/app.ts` in production HTTPS).
- Cookies emit `HttpOnly; Secure; SameSite=None; Partitioned` (verify cookie domain scoping if `app.` and `api.` are split across subdomains).
- Never pass PATs, OAuth tokens, or session tokens in URL query strings.
- Store `ONE_VAULT_MASTER_KEY` (or KMS key URI), `ONE_WEBHOOK_SECRET`, `ONE_SESSION_SECRET`, `DATABASE_URL`, and `GEMINI_API_KEY` exclusively in Secret Manager / KMS—never in repo files or `VITE_*` client variables.

---

## 4. Production Component Ownership & Recovery Summary

| Component | Recommended Service | Owner | Recovery Procedure |
| :--- | :--- | :--- | :--- |
| **Web / API / MCP Pods** | Cloud Run / Kubernetes (min 2–3 instances across 2 AZs) | Platform / SRE | Roll back immutable container image digest (`< 5 min`). |
| **Primary Database** | Managed PostgreSQL 16+ (Multi-AZ + PITR) | Database / SRE | Automated daily snapshots + 7–30 day PITR; rehearse restore monthly in staging. |
| **Cache & Rate Limit** | Managed HA Redis | Platform / SRE | Recreate from IaC; transient rate-limit/session rebuild safely fails closed to re-auth. |
| **Secret Wrapping** | Cloud KMS | Security | Dual-control IAM + key-version rotation; never delete prior key versions until all DEKs re-wrapped. |
| **Monitoring & Alerts** | Cloud Monitoring / Prometheus + PagerDuty | SRE / On-Call | Alert on `5xx > 1%`, `p95 > 500ms`, DB connection saturation, circuit-breaker open > 2 min, cert expiry < 21d. |

---

## 5. Production Deployment & Safe Migration Rules

1. **Automated Build Gate:** Require `npm run lint`, `npm run build`, `npx --yes tsx --test tests/*.test.ts`, `bun audit`, and `gitleaks` CI checks to pass on the exact commit SHA before tagging a release artifact.
2. **Pre-Migration Checklist (Never run unreviewed destructive SQL in production):**
   - Peer-review migration SQL (prefer expand-and-contract backward-compatible migrations).
   - Take and verify a pre-migration database snapshot.
   - Test migration + forward-fix/rollback script against a staging clone first.
   - Require explicit production operator approval in deployment logs.
3. **Post-Deploy Verification & Rollback:**
   - Hit `GET /api/v1/health` (`200 ok`), verify DB connectivity, check 5xx rate for 15 minutes; immediately revert traffic split to the previous container image digest on any error spike.
