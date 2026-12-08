# MARCO-POLIT Platform Threat Model & Incident Runbook

## 1. Threat Model & Implemented Controls

| Threat Vector | Mitigation Implemented | Verification Test |
| :--- | :--- | :--- |
| **Cross-Tenant IDOR / Data Leakage** | Every workspace endpoint uses `enforceWorkspaceTenant` checking active DB membership, RBAC, and PAT `workspace_id` lock; PostgreSQL RLS migrations provided for cloud DB. | `tests/tenant-isolation.test.ts` |
| **Personal Secret Access by Org Admins/Members** | `vault_credentials.scope = 'personal'` filters by `owner_user_id = currentUserId` across list, rotate, revoke, and runtime decryption. | `tests/tenant-isolation.test.ts` |
| **Vault Ciphertext Tampering / Cross-Tenant Key Swap** | AES-256-GCM envelope encryption binds `workspaceId + credentialId + provider` into GCM AAD on both DEK wrap and secret encryption. | `tests/vault.test.ts` |
| **SSRF Against Cloud Metadata / Loopback / IPv6** | `server/egress-guard.ts` blocks HTTP, embedded URL credentials, `.internal`/`.local`, RFC1918, `169.254.0.0/16`, `[::1]`, IPv6 ULA (`fc00::/7`), and resolves DNS before connecting. | `tests/egress-and-tools.test.ts` |
| **Unapproved Consequential AI / MCP Writes** | `tool_approvals` pauses `consequential` tools (`docs.write`, `docs.delete`, `github.create_issue`, `http.post_json`) at `pending_approval` across Console, Intelligence, Workflows, and MCP Gateway. | `tests/egress-and-tools.test.ts`, `tests/mcp-gateway.test.ts` |
| **MCP Session Hijacking & Stale Revoked PATs** | `McpGatewayManager` checks `entry.userId === auth.userId && entry.workspaceId === auth.workspaceId` on every request (`403` otherwise); revoking a PAT or removing a member immediately terminates active MCP sessions. | `tests/mcp-gateway.test.ts` |
| **Billing Webhook Spoofing / Replay / Out-of-Order** | HMAC-SHA256 verification over raw body (`timingSafeEqual`), `UNIQUE(provider, event_id)` deduplication, and `eventCreatedAt < last_event_at` stale event rejection. | `tests/billing.test.ts` |
| **Concurrent Seat Over-Allocation Race** | `allocateWorkspaceSeat` executes inside `BEGIN IMMEDIATE` transaction checking `COUNT(*) < purchased_seats`. | `tests/billing.test.ts` |

## 2. Incident Response Runbooks

### A. Suspected Compromised Personal Access Token (`one_pat_*`) or User Session
1. Revoke the compromised PAT via `DELETE /api/v1/workspaces/:workspaceId/api-keys/:keyId` (immediately revokes active MCP Gateway sessions via `revokeWorkspaceTokenSessions`).
2. Rotate or revoke active user sessions in `Permissions & Security`.
3. Inspect `Activity & Audit History` (`MARCO-POLIT Logs`) filtered by correlation IDs and `api_key.created` / `tool.executed` events.

### B. Suspected Vault Secret Exposure
1. Immediately rotate the secret inside `MARCO-POLIT Vault` (`POST /vault/:credentialId/rotate`, increments `key_version`) or revoke it (`DELETE /vault/:credentialId`, overwrites ciphertext fields with `REVOKED`).
2. Rotate the upstream provider key (Gemini / GitHub / OpenAI / Anthropic).
3. If the platform `ONE_MASTER_KEY` is suspected compromised, provision a new master key version and re-wrap all active `vault_credentials` DEKs.

### C. Upstream AI Provider Outage or Latency Degradation
1. Check `MARCO-POLIT Monitor` (`Developer & Monitor`) for per-provider circuit breaker states (`open` vs `closed`).
2. MARCO-POLIT Router automatically trips a 30-second circuit breaker after 3 consecutive upstream errors; reroute default workspace profile to a healthy provider if needed.
