# Security Summary

**Reviewed Files**: 29 (`server/*.ts`, `src/**/*.tsx`, `tests/*.ts`, `db/migrations/*.sql`, `package.json`, `.env.example`, `metadata.json`)  
**Issues Resolved**: 3

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Outbound HTTP Redirect Handling | `server/connectors.ts`, `server/models.ts` | 676, 730 (`connectors.ts`); 259, 284 (`models.ts`) | Outbound requests for webhooks, custom REST tools, and custom OpenAI-compatible endpoints validated the initial HTTPS URL, but allowed automatic HTTP redirects that could point to private or metadata addresses. | High | Fixed | Set `redirect: 'error'` on outbound connector and model fetches so HTTP redirects are blocked before any redirected target is contacted. |
| Transport & Browser Policy Headers | `server/app.ts` | 180–186 | API responses set `X-Content-Type-Options` and `Referrer-Policy`, but lacked `Permissions-Policy` and production HTTPS `Strict-Transport-Security`. | Medium | Fixed | Added `Permissions-Policy: camera=(), microphone=(), geolocation=()` and production HTTPS `Strict-Transport-Security`. |
| Account Deletion & Data-Rights Cleanup | `server/mcp-gateway.ts`, `server/app.ts`, `src/components/AccountView.tsx` | 262 (`mcp-gateway.ts`); 1700–1798 (`app.ts`) | Deleting an account removed database rows, but did not immediately close active in-memory MCP sessions; account profile correction was absent and exports omitted personal documents and actor audit events. | Medium | Fixed | Added `revokeUserSessions` on account deletion, `PATCH /api/v1/account` for display-name correction, expanded secret-free data export, and updated the UI email label accurately. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Secrets & Encryption | `server/vault.ts`, `.env.example` | No API keys or credentials are hardcoded in source control; Vault secrets use AES-256-GCM envelope encryption with per-secret keys wrapped outside the database. |
| Database Queries | `server/db.ts`, `server/app.ts`, `server/routes-platform.ts` | Uses prepared statements with parameterized placeholders across SQLite operations, plus PostgreSQL Row-Level Security migration scripts for cloud deployment. |
| Access Control & Tenant Isolation | `server/app.ts`, `server/rbac.ts`, `server/mcp-gateway.ts` | Every workspace endpoint verifies server-derived identity, active database membership, 7-role permissions, and PAT workspace binding; cross-tenant probes fail with `403`. |
| Dependency Security | `package.json`, `bun.lock` | `bun audit` checked all 291 installed packages and reported zero known vulnerabilities. |

## PoC Verification

### Outbound Redirect Blocking (`http.get_json` & Custom REST Connectors)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Outbound URL redirect handling |
| Impact | High |
| Affected File | `server/connectors.ts:666-677` |
| Test Scenario | Local HTTP test server responds with `302 Location: http://169.254.169.254/latest/meta-data/` when called by `http.get_json`. |

#### How It Was Fixed
Configured Node `fetch()` with `redirect: 'error'` on outbound connector, webhook, and custom model provider requests after initial URL and DNS validation.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `executeWorkspaceTool` in `server/connectors.ts:655` receives `http.get_json` targeting the bounce endpoint | Request enters URL validation |
| 2 | `validateOutboundUrl` checks protocol/host/IP rules, then `fetch(..., { redirect: 'error' })` executes at `server/connectors.ts:666-677` | Server responds `302` |
| 3 | Node `fetch` immediately aborts on the redirect response without following `Location` to `169.254.169.254` | **Handled Safely** (verified by `tests/egress-and-tools.test.ts`) |

#### Conclusion
**Fix Verified** - Redirect responses from external endpoints can no longer force the backend to follow links to private or metadata IP addresses.

### Account Deletion MCP Teardown & Data-Rights Correction/Export

#### Summary
| Field | Value |
|---|---|
| Issue Type | Stale session cleanup & incomplete data-rights API |
| Impact | Medium |
| Affected File | `server/app.ts:1699-1812`, `server/mcp-gateway.ts:262-269` |
| Test Scenario | Authenticated member updates display name (`PATCH /api/v1/account`), exports account data (`GET /api/v1/account/export`), deletes account (`DELETE /api/v1/account`), and retries `GET /api/v1/auth/me`. |

#### How It Was Fixed
Added immediate `mcpGateway.revokeUserSessions(authUser.id)` teardown before deleting the user record, added validated profile correction (`PATCH /api/v1/account`), and expanded JSON exports to include personal workspace documents and actor audit events without any Vault plaintext secrets.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `PATCH /api/v1/account` validates display name (2–80 chars) and updates `users` | Profile updated & audited |
| 2 | `GET /api/v1/account/export` queries only `owner_user_id = authUser.id` credentials, `personal` workspace docs, and user audit records | Secret-free JSON export returned |
| 3 | `DELETE /api/v1/account` verifies password, calls `mcpGateway.revokeUserSessions`, deletes user row, clears cookie; follow-up `/auth/me` hits session lookup | **Handled Safely** (`401 Unauthorized` verified in `tests/tenant-isolation.test.ts`) |

#### Conclusion
**Fix Verified** - Account corrections, secret-free exports, and complete session/MCP teardown execute safely within tenant boundaries.
