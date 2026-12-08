# Deployment, Operations and Disaster Recovery Runbook — MARCO-POLIT Platform

**Document Version:** 1.0.0  
**Target Platform:** Google Cloud Run (Container Compute) & Cloud SQL (PostgreSQL 16 Enterprise HA)  
**Classification:** Operational Runbook

---

## 1. Production Deployment Procedure

### Step 1: Pre-Deployment Validation
```bash
# 1. Run full test suite (must pass 27/27 tests)
npx tsx --test tests/*.test.ts

# 2. Verify static type checks & production build
npx tsc --noEmit
npm run build
```

### Step 2: Database Migration Execution
```bash
# Set migration admin connection string (with SSL enforced)
export DATABASE_URL="postgresql://marco_polit_migrator:***@cloudsql-host:5432/marco_polit_prod?sslmode=require"

# Apply pending PostgreSQL migrations
npx tsx -e "
import { getPgPool } from './server/pg-adapter';
import { applyPgMigrations } from './server/pg-migration';
const pool = getPgPool();
applyPgMigrations(pool).then(r => { console.log('Applied:', r); process.exit(0); });
"
```

### Step 3: Application Container Deployment
```bash
# Deploy to Google Cloud Run with least-privilege service account
gcloud run deploy marco-polit-api \
  --image gcr.io/marco-polit-prod/api:v0.1.0-alpha.1 \
  --region asia-southeast1 \
  --platform managed \
  --min-instances 2 \
  --max-instances 10 \
  --cpu 2 --memory 2Gi \
  --set-env-vars NODE_ENV=production \
  --set-secrets KMS_MASTER_KEY=marco-polit-vault-key:latest \
  --add-cloudsql-instances marco-polit-prod:asia-southeast1:marco-polit-db
```

### Step 4: Health Check & Smoke Validation
```bash
# Verify API health check endpoint
curl -f https://api.marco-polit.com/api/v1/status
# Expected response: {"status":"healthy","uptimeSeconds":...,"database":"connected"}
```

---

## 2. Automated Rollback Procedures

### Container Rollback (< 30 Seconds)
If errors or regressions occur immediately post-deployment:
```bash
# Revert 100% traffic to the preceding stable revision
gcloud run services update-traffic marco-polit-api --to-revisions PREVIOUS_REVISION=100
```

### Database Schema Rollback
If a schema migration must be rolled back:
1. Route ingress to maintenance mode using operator kill switch:
   `POST /api/v1/operator/emergency/toggle-flag` with `flagKey="maintenance_mode", enabled=true`.
2. Apply reverse rollback scripts in descending order:
   ```bash
   psql "$DATABASE_URL" -f db/migrations/rollback/004_rollback.sql
   psql "$DATABASE_URL" -f db/migrations/rollback/003_rollback.sql
   psql "$DATABASE_URL" -f db/migrations/rollback/002_rollback.sql
   psql "$DATABASE_URL" -f db/migrations/rollback/001_rollback.sql
   ```
3. Lift maintenance mode after verification.

---

## 3. Disaster Recovery & KMS Escrow Restoration

### Scenario A: Full Database Volume Loss (Point-in-Time Recovery)
1. Restore Cloud SQL instance from latest daily snapshot via Cloud Console or `gcloud sql backups restore`.
2. Replay Write-Ahead Logs (WAL) to restore data up to 5 minutes prior to failure (RPO < 1 hour, RTO < 30 minutes).

### Scenario B: KMS Master Key Loss / Multi-Region Recovery
If primary master keys are lost or migrating to an isolated disaster recovery environment:
1. Retrieve encrypted escrow package from secure offline vault storage.
2. Operator provides dual-custody passphrase and executes restoration:
   ```bash
   npx tsx -e "
   import fs from 'fs';
   import { ManagedKmsService } from './server/kms';
   const kms = new ManagedKmsService();
   const bundle = fs.readFileSync('/secure/escrow-bundle.json', 'utf8');
   kms.restoreEscrowBundle(bundle, process.env.ESCROW_PASSPHRASE, { userId: 'admin', isOperator: true })
     .then(r => console.log('KMS Escrow Restored:', r));
   "
   ```
3. Verify that restored KMS successfully decrypts existing vault credentials via `decryptSecret()`.
