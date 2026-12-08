# MARCO-POLIT v0.1.0-alpha.1 — GCP Deployment Guide

## Overview
This guide outlines the production deployment architecture for MARCO-POLIT on Google Cloud Platform (GCP) using zero-budget / free-tier principles during the alpha phase, with a seamless upgrade path to fully managed commercial infrastructure.

---

## Architecture Components

### 1. Frontend: Firebase Hosting (Spark Plan)
- **Service**: Firebase Hosting (Static web hosting).
- **Cost**: ₹0 / month (10 GB storage, 10 GB/month transfer included).
- **Configuration**: Managed via `firebase.json` with SPA rewrites, strict security headers (CSP, X-Frame-Options, HSTS), and immutable asset caching.

### 2. Backend API: Cloud Run (Serverless Container)
- **Service**: Google Cloud Run (Containerized Express Node.js application).
- **Cost**: Scale-to-zero pricing (Free tier covers 2 million requests/month).
- **Configuration**: Docker container listening on port 8080 with automated health probes (`/api/v1/status`).

### 3. Database: Cloud SQL PostgreSQL (Enterprise / Developer Edition)
- **Service**: PostgreSQL 15+ on Google Cloud SQL with Row Level Security (RLS).
- **Cost**: Scale-to-zero developer tiers or free-tier compatible minimal instances.
- **Migration & Schema**: Managed via SQL migration scripts (`db/migrations/`) enforcing strict multi-tenant isolation.

### 4. Secret Management & Encryption
- **Secret Manager**: Secure storage for database connection strings and JWT signing keys.
- **Cloud KMS**: Hardware-backed or software-emulated key management service for tenant envelope encryption (DEK/KEK architecture).

---

## Deployment Steps

1. **Build Frontend**:
   ```bash
   npm run build
   ```
2. **Deploy to Firebase Hosting**:
   ```bash
   firebase deploy --only hosting
   ```
3. **Deploy Backend Container to Cloud Run**:
   ```bash
   gcloud run deploy marco-polit-api \
     --image gcr.io/PROJECT_ID/marco-polit-api:v0.1.0-alpha.1 \
     --platform managed \
     --region asia-southeast1 \
     --allow-unauthenticated
   ```
