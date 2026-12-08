# Deployment & Rollback Runbook — MARCO-POLIT Platform

## 1. Deployment Pipeline
- Automated build (`npm run build`), unit/integration testing (`npx tsx --test`), and containerized rolling deployments.
- Database migrations executed via transactional DDL scripts prior to container rollout.

## 2. Rollback Procedure
- Instant container image rollback to previous stable tag in orchestrator.
- Database migration rollback scripts maintained for all schema changes.
