# MARCO-POLIT — Marketing Claims Evidence Matrix & Public Web Launch Checklist

**Principle:** Every public claim on MARCO-POLIT's marketing site, auth page, or Help Centre must map directly to implemented code and verified test evidence. Never publish fake customer testimonials, reviews, badges, or unverified capacity/compliance claims.

---

## 1. Marketing Claim -> Implemented Evidence Map (Part 14.2)

| Public Statement | Allowed? | Exact Implemented Evidence | What Must NOT Be Claimed |
| :--- | :--- | :--- | :--- |
| "MARCO-POLIT connects supported AI models (Gemini, OpenAI, Anthropic, custom HTTPS gateways) and verified workspace tools." | **Yes** | `server/models.ts` (`SUPPORTED_MODEL_CATALOGUE`), `server/connectors.ts` (`CONNECTOR_MARKETPLACE`), `ConnectorsView.tsx` | Do NOT say "every app" or "every website" is supported. |
| "Every workspace enforces strict tenant boundaries and 7-role RBAC." | **Yes** | `server/db.ts` (`resolveTenantContext`), `server/rbac.ts`, `tests/tenant-isolation.test.ts`, `tests/auth-rbac.test.ts` | Do NOT claim SOC 2, ISO 27001, or third-party pentest certification until audited. |
| "API keys and OAuth tokens are encrypted at rest with AES-256-GCM inside MARCO-POLIT Vault." | **Yes** | `server/vault.ts` (HKDF + per-secret 256-bit DEK + GCM AAD), `tests/vault.test.ts` | Do NOT claim hardware HSM/Cloud KMS rotation until `REL-05` is wired. |
| "Consequential write actions pause for explicit human approval by default." | **Yes** | `server/connectors.ts` (`pending_approval` gate), `tests/egress-and-tools.test.ts`, `tests/mcp-gateway.test.ts` | Do NOT claim zero risk of external API side effects once a user clicks Approve. |
| "Remote MCP Gateway & Bridge with instant PAT revocation and session-hijacking checks." | **Yes** | `server/mcp-gateway.ts`, `tests/mcp-gateway.test.ts` | Do NOT claim multi-pod HA MCP clustering until Redis session affinity (`REL-03`) is built. |
| "SSRF protection blocks loopback, private RFC1918, cloud metadata IPs, and unsafe redirects." | **Yes** | `server/egress-guard.ts`, `redirect: 'error'`, `tests/egress-and-tools.test.ts` | Do NOT claim "perfect security" or "unhackable". |
| "Transparent usage quotas (`250` Free / `5,000` Plus / `25,000` Team / `250,000` Enterprise runs/mo)." | **Yes** | `server/db.ts` (`plans`), `server/billing.ts` (`PLAN_COMMERCIAL_TERMS`), `BillingView.tsx` | Do NOT advertise "unlimited AI usage" or "unlimited integrations". |
| "100,000-user proven scale" / "PCI DSS / WCAG Certified" / "99.99% SLA" | **NO (Blocked)** | Local smoke test measured concurrency 20 only (`docs/CAPACITY_REPORT.md`); no formal audit yet. | Blocked until staging `k6` reports, accessibility audit, and uptime tracking exist. |

---

## 2. Public Website Pages Inventory (Part 14.1)

| Page / Route | Current State | Pre-GA Owner Action Required |
| :--- | :--- | :--- |
| **Landing / Auth Entry (`/` unauthenticated)** | Implemented in `src/components/AuthScreen.tsx` with honest Stage 1 Internal Alpha notice, 18+ age gate, and link to `/api/v1/status`. | Add dedicated public marketing landing page before Stage 3 Public Beta. |
| **Pricing & Plans** | Implemented inside authenticated `BillingView.tsx` (`PLAN_COMMERCIAL_TERMS`) with transparent caps & Pre-GA Sandbox notice. | Expose unauthenticated `/pricing` route with final currency/tax entity terms prior to paid GA. |
| **Integrations Directory** | Implemented inside `ConnectorsView.tsx` displaying `Official Verified`, `OAuth Configurable`, `Community`, `Experimental`, and `Unavailable` tiers. | Optionally mirror read-only directory on public site. |
| **Security & Privacy** | Drafts exist in `legal/PRIVACY_POLICY_DRAFT.md`, `TERMS_OF_SERVICE_DRAFT.md`, `DATA_PROCESSING_AGREEMENT_DRAFT.md`, `docs/release/SECURITY_RELEASE_REPORT.md`. | Counsel review + populate legal entity, physical address, and Grievance Officer contact. |
| **Help Centre, Support & Live Status** | Implemented live in `HelpSupportView.tsx` + `GET /api/v1/status`. | Wire production support email/portal + external uptime monitor page. |

---

## 3. SEO & Crawlability Checklist (Part 14.3)

- [x] Descriptive `<title>`, `<meta name="description">`, OpenGraph (`og:title`, `og:description`, `og:site_name`), and Twitter cards (`index.html`).
- [x] Accurate `WebApplication` JSON-LD structured data at `softwareVersion: "0.1.0-alpha.1"` (`index.html`).
- [x] `public/robots.txt` blocks `/api/` crawling while referencing `sitemap.xml`.
- [x] `public/sitemap.xml` present (update `<loc>` domain placeholder once custom domain is provisioned).
- [ ] Configure canonical HTTPS domain redirects (`www` -> apex or vice versa) and 404/brand social OG card image (`1200x630`) before public launch.
