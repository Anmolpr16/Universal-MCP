# MARCO-POLIT v0.1.0-alpha.1 — GCP Cost Control & Zero-Budget Policy

## Policy Statement
MARCO-POLIT maintains a strict **Zero-Budget Publication Policy** for all alpha releases. No paid cloud resources, active billing accounts, or commercial subscriptions are required to evaluate, test, or deploy the static web application.

---

## Cost Governance Measures

### 1. Zero-Cost Allowances
- **Firebase Hosting**: Operates strictly within the Spark Plan limits (10 GB storage, 10 GB/month data transfer). No credit card required.
- **Cloud Run**: Configured with minimum instances set to `0` to ensure zero idle cost when traffic is absent.
- **Cloud SQL**: Deferred in the zero-budget phase; local SQLite / PGLite is used for zero-cost testing and validation.

### 2. Budget Alerts & Quota Guardrails
- **Billing Alerts**: Setting GCP Cloud Billing budget alerts at ₹0 / $0 threshold for all experimental projects.
- **API Quotas**: Restricting Google GenAI API calls to free tier developer rate limits.

### 3. Financial Risk Prohibitions
- Automated scripts are prohibited from provisioning high-availability multi-region Cloud SQL instances or load balancers without explicit administrative approval and active payment method confirmation.
