# Production Deployment & Infrastructure Report — MARCO-POLIT Platform

**Report Date:** December 7, 2026  
**Infrastructure Target:** Google Cloud Platform (GCP) / Hybrid Cloud  
**Deployment Target State:** Automated Blue/Green Container Rolling Deployment  
**Status:** VALIDATED PRE-PROVISIONING (Ready for Staged Beta Execution)

---

## 1. Verified Infrastructure Components

| Subsystem | Target Provider & Configuration | Current Validation Status |
|---|---|---|
| **Production Database** | Google Cloud SQL (PostgreSQL 16 Enterprise, High Availability dual-zone, 2 vCPU, 8 GB RAM, 100 GB SSD) | Migrations 001–004 verified with RLS; live instance awaiting human cloud provisioning. |
| **Connection Pooling** | Cloud SQL Auth Proxy + PgBouncer / `pg.Pool` connection pooling (Max 20 conns/container). | Validated in `server/pg-adapter.ts`. |
| **Secret Management** | Google Secret Manager (`MARCO_POLIT_SECRET_KEY`, `SESSION_SECRET`, `STRIPE_WEBHOOK_SECRET`). | Validated via environment resolution fallback. |
| **Key Management (KMS)** | Google Cloud KMS (`projects/*/locations/global/keyRings/*/cryptoKeys/*`). | Interface verified via `server/kms.ts` (currently software-emulated in alpha). |
| **Backend Compute** | Google Cloud Run (Containerized Node.js 22 LTS, auto-scaling 2 to 10 instances, 1 vCPU, 2 GB RAM). | Docker/Vite production build verified (`npm run build`). |
| **Frontend Assets** | Cloud Run co-hosted with Vite static compression / Cloud CDN caching. | Verified (`dist/` built with gzip assets). |
| **TLS & Custom Domain** | Cloud Load Balancing with Google-managed SSL/TLS certificates and HSTS enforcement. | HSTS & Permissions-Policy verified in `server/app.ts`. |
| **Monitoring & Alerting** | Cloud Logging & Monitoring, Error Reporting, and in-memory `MARCO-POLIT Monitor` telemetry. | Validated in `server/telemetry.ts`. |
| **Encrypted Backups** | Cloud Storage Coldline with automated daily exports and 30-day lifecycle retention. | Verified in `server/pg-migration.ts`. |

---

## 2. Deployment Pipeline & Blue/Green Execution

```
[ Git Push / Release Tag ]
           │
           ▼
[ CI/CD Automated Test Runner ] (Runs 24/24 TAP Test Suites)
           │ (Must pass 100%)
           ▼
[ Migration Pre-Check ] (Executes db/migrations with dry-run verification)
           │
           ▼
[ Docker Container Build ] (Multi-stage build compiling frontend & backend)
           │
           ▼
[ Staging Cloud Run Deployment ] (Smoke tests & synthetic health probes)
           │ (Approval Gate)
           ▼
[ Production Blue/Green Traffic Shift ] (10% -> 50% -> 100% traffic migration)
```

---

## 3. Rollback Procedures & Incident Containment

1. **Application Container Rollback:** Cloud Run traffic can be instantly routed back to the preceding revision tag within < 10 seconds via Cloud Console or `gcloud run services update-traffic`.
2. **Database Rollback:** If migration rollback is required, reverse scripts `db/migrations/rollback/` restore schema state without dropping tenant workspaces.
3. **Emergency Platform Containment:** Authorized operators can trigger global kill switches (`checkout_disabled`, `mcp_gateway_disabled`, `maintenance_mode`) or apply traffic block rules directly via `server/routes-emergency.ts`.
