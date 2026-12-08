# Changelog

All notable changes, security controls, and release readiness updates to **MARCO-POLIT** (`marco-polit-platform`) are documented in this file. Versioning follows Semantic Versioning (`MAJOR.MINOR.PATCH-prerelease`).

---

## [0.1.0-alpha.1] - 2026-12-07

**Release Classification:** Stage 1 (Internal Alpha Only — Pre-GA; Live Billing Disabled)

### Implemented Platform & Security Capabilities
- **Accounts & Workspaces:** Password auth (`scryptSync`), 256-bit HttpOnly partitioned sessions (`POST /auth/rotate`, `/logout`, `/sessions/:id/revoke`), 5-attempt lockout, Personal + Organization workspaces, email-bound invitations, 7-role RBAC, and account correction/export/deletion (`PATCH/GET/DELETE /api/v1/account`).
- **Age Eligibility Gate (Part 6.9):** Mandatory server-side + UI 18+ confirmation (`confirmAdultAge: true`) persisted via `age_confirmed_at`.
- **MARCO-POLIT Vault:** AES-256-GCM envelope encryption (`ONE_VAULT_MASTER_KEY` / HKDF + per-secret DEK + AAD binding) with rotation, cryptographic shredding, and personal vs. shared secret scopes.
- **AI Providers & Orchestration:** Adapters for Gemini (`@google/genai`), OpenAI, Anthropic, and SSRF-guarded custom OpenAI-compatible gateways with retries and 30s circuit breakers.
- **Connectors, MCP & Workflows:** Tiered marketplace (`one_docs`, `github`, `http_webhook`, `oauth_configurable` Google Drive/Calendar, explicit Community/Experimental/Unavailable separation), `MARCO-POLIT Studio` custom REST tools, `MARCO-POLIT Gateway` Streamable HTTP MCP server (`403` hijack protection, immediate PAT revocation), `MARCO-POLIT Bridge`, and idempotent sequential `MARCO-POLIT Flow` workflows.
- **Safety & Release Controls (Parts 6.8–18):**
  - SSRF protection blocking private/loopback/metadata IPs and HTTP redirects (`redirect: 'error'`).
  - Consequential tool approval queue (`202 pending_approval`).
  - Server-side `platform_feature_flags` table & deterministic workspace rollout + emergency kill switches (`connector.*.enabled`, `feature.workflows.enabled`, `feature.mcp_gateway.enabled`, `feature.custom_studio.enabled`, `feature.live_billing.enabled = false`).
  - Transparent commercial terms (`PLAN_COMMERCIAL_TERMS`), sandbox-only billing ledger, atomic seat locks, and complete webhook lifecycle handling.
  - Honest public `GET /api/v1/status` endpoint, in-app Help Centre & Status page (`HelpSupportView`), onboarding safety checklist (`HomeDashboard`), and secret-filtering structured feedback (`POST /api/v1/workspaces/:workspaceId/feedback`).
  - SEO/crawlability baseline (`index.html` metadata & JSON-LD, `public/robots.txt`, `public/sitemap.xml`).

### Known Stage-1 Alpha Limitations (Blockers for Public Beta / GA)
- Runtime uses single-node local SQLite (`./data/marco-polit.db`) instead of Managed PostgreSQL + Redis (`REL-01`, `REL-03`).
- Live payment processing is disabled (`REL-02`).
- Missing email verification, self-service password reset, MFA, Cloud KMS key wrapping, automated CI/CD, external penetration test, and staging `k6` 100k load report (`REL-04`–`REL-08`).

---

## Release Promotion, Versioning & Rollback Procedure (Part 17.2)

1. **Tagging:** Every release candidate receives an immutable tag (`vX.Y.Z[-prerelease]`) matching `package.json` and `index.html` `softwareVersion`.
2. **Pre-Promotion Automated Gate:** `npm run lint` (`tsc --noEmit`), `npx tsx --test tests/*.test.ts`, `bun audit`, `npm run build`, and Playwright smoke verification must all pass before staging promotion.
3. **Human Operator Approval Gate:** No release moves to Public Beta or General Availability without explicit written sign-off from the platform operator verifying blocker resolution in `docs/release/INITIAL_RELEASE_ASSESSMENT.md`.
4. **Rollback Procedure:**
   - **Application Rollback:** Re-point load balancer / Cloud Run revision to the previous known-good immutable container image digest (`< 2 minutes`), or toggle affected `platform_feature_flags` entries (`enabled = 0`) for instant feature/connector mitigation without redeployment.
   - **Database Migration Rule:** Only deploy **backward-compatible additive migrations** (new nullable columns/tables first; defer destructive drops until after old app revision is retired). Never execute unverified destructive down-migrations against production data; restore from PITR snapshot (`docs/operations/RELIABILITY_SLOS_MONITORING_AND_BACKUPS.md`) if data corruption occurs.
