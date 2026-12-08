# Release Readiness Checklist — MARCO-POLIT Platform

## 1. Functional Verification
- [x] Account registration, password hashing (scrypt), and session login.
- [x] Workspaces, membership management, and RBAC role definition.
- [x] Model-provider connections (OpenAI, Anthropic, Gemini, DeepSeek, Ollama, Custom).
- [x] Secure API-key management with workspace scope.
- [x] App integrations, marketplace connectors, and custom MCP gateway bridging.
- [x] Tool execution with consequential approval gates.
- [x] Credential rotation and immediate revocation.
- [x] Execution history and workspace audit logging.
- [x] Usage tracking and monitor telemetry.

## 2. Security Verification
- [x] No unresolved critical security vulnerabilities in dependency scan.
- [x] Tenant isolation verified across SQLite and PostgreSQL RLS schemas.
- [x] AES-256-GCM envelope encryption of sensitive vault credentials.
- [x] Zero credential exposure in frontend code, logs, or API responses.
- [x] Role-based and tenancy authorization enforcement on all API routes.
- [x] Secure OAuth redirect validation and SSRF egress guard blocking private IP ranges.
- [x] Rate limiting and request correlation headers.
- [x] Incident response procedures and emergency operator kill switches.

## 3. Billing Verification
- [x] Independent customer billing accounts and subscription plans (Free, Plus, Team, Enterprise).
- [x] Correct seat allocation and enforcement limits.
- [x] Idempotent webhook payment processing (preventing replay attacks).
- [x] Failed payment grace periods, refunds, and cancellations.
- [x] Plan upgrade/downgrade behavior and invoice generation.

## 4. Performance & Reliability
- [x] Baseline performance measurements and concurrency verification.
- [x] Backup and SQLite/PostgreSQL restore testing.
- [x] Deployment and rollback runbooks documented.

## 5. Legal & Privacy
- [x] Privacy policy draft, terms of service draft, and DPA draft created.
- [x] Data inventory and retention schedules established.
