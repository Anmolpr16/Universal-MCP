# Production Architecture — MARCO-POLIT Platform

## 1. System Overview
MARCO-POLIT Platform is built on a resilient, modular full-stack TypeScript architecture designed for horizontal scalability, high availability, and defense-in-depth security.

```
┌────────────────────────────────────────────────────────┐
│               Client Single Page App (React 18)        │
│          Tailwind CSS · Vite · Streamable HTTP MCP     │
└──────────────────────────┬─────────────────────────────┘
                           │ HTTPS / JSON / MCP
                           ▼
┌────────────────────────────────────────────────────────┐
│            API Gateway & Application Server            │
│  Express.js · Security Headers · SSRF Egress Guard     │
│  RBAC Middleware · Correlation ID Tracking             │
├──────────────────────────┬─────────────────────────────┤
│   Managed KMS Engine     │   Connection Pool Adapter   │
│   KEK/DEK Separation     │   pg.Pool · RLS Transaction │
│   Dual-Custody Escrow    │   SET LOCAL app.current_*   │
└────────────┬─────────────┴──────────────┬──────────────┘
             │                            │
             ▼                            ▼
┌──────────────────────────┐ ┌───────────────────────────┐
│ Cloud KMS / HSM Escrow   │ │ Cloud SQL (PostgreSQL 16) │
│ AES-256-GCM Envelope     │ │ Enforced RLS Migrations   │
│ Zero-Plaintext Storage   │ │ 100% Table Schema Parity  │
└──────────────────────────┘ └───────────────────────────┘
```

## 2. Core Subsystems
1. **Frontend UI:** React 18 SPA with Tailwind CSS, supporting workspace switching, team invitations, credential vaulting, AI model routing, workflow composition, and developer monitor telemetry.
2. **Backend Services:** Express.js Node.js server running TypeScript co-hosted with Vite in development (`server.ts` / `server/app.ts`), featuring strict middleware protection, SSRF egress validation, and request correlation tracking.
3. **Managed KMS Engine (`server/kms.ts`):** Cryptographic separation of Key Encryption Keys (KEKs) and Data Encryption Keys (DEKs), key versioning, zero-plaintext re-wrapping, and dual-custody passphrase escrow.
4. **Database Connection Pool (`server/pg-adapter.ts`):** Production PostgreSQL adapter wrapping queries in tenant-scoped transactions with `SET LOCAL app.current_workspace_id`.
5. **Database Migration & Parity Engine (`server/pg-migration.ts`):** Complete schema parity across all 30 database entities with sequential forward migrations and rollback scripts.
