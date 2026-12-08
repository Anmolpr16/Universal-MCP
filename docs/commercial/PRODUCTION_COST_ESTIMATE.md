# Production Infrastructure Cost Estimate — MARCO-POLIT Platform

**Estimate Date:** December 7, 2026  
**Infrastructure Target:** Google Cloud Platform (Primary) vs. AWS (Alternative)  
**Lifecycle Stages:** Stage 1 (Controlled Alpha/Beta: 50–500 DAU), Stage 2 (Growth: 5,000 DAU), Stage 3 (Scale: 50,000 DAU)

---

## 1. Cloud Provider Comparison & Architecture Matrix

| Infrastructure Layer | Google Cloud Platform (Recommended) | Amazon Web Services (Alternative) | Cost Trade-Off Rationale |
|---|---|---|---|
| **Managed Relational DB** | **Cloud SQL for PostgreSQL 16** (Developer Tier: 1 vCPU, 3.75 GB RAM, scale-to-zero / 20 GB SSD) | **Amazon RDS PostgreSQL** (db.t4g.small, 2 vCPU, 2 GB RAM, 20 GB gp3) | Cloud SQL Developer Edition supports scale-to-zero and low base costs during initial alpha/beta testing. |
| **Serverless Compute** | **Google Cloud Run** (2 vCPU, 2 GB RAM, auto-scaling 0 to 10 instances) | **AWS Fargate / ECS** (0.5 vCPU, 1 GB RAM tasks) | Cloud Run scales to zero during off-peak hours with sub-second scale-up. |
| **Key Management (KMS)** | **Google Cloud KMS** (Global KeyRing, AES-256-GCM CryptoKey) | **AWS KMS** (Customer Managed Key) | ~$0.06/key/month + $0.03 per 10,000 operations across both providers. |
| **Secrets Management** | **Google Secret Manager** (Active secret versions, automatic rotation) | **AWS Secrets Manager** | GCP: $0.06/secret/month + $0.03/10k API calls. AWS: $0.40/secret/month. |
| **Egress & Load Balancing** | **Cloud Load Balancing** (Serverless Network Endpoint Group, Google-managed SSL) | **AWS Application Load Balancer (ALB)** | GCP Cloud Load Balancing provides globally distributed Anycast IPs with free auto-renewing SSL certificates. |
| **Backup Storage** | **Cloud Storage (Nearline/Coldline)** with 30-day lifecycle expiration | **Amazon S3 Standard-IA / Glacier** | ~$0.010/GB/month for encrypted off-site disaster recovery backups. |

---

## 2. Monthly Cost Breakdown by Deployment Stage

### Stage 1: Controlled Beta (Current Target: 50–500 Active Users)
Designed to minimize idle costs while providing enterprise security and RLS data isolation:
- **Cloud SQL PostgreSQL (Developer/Shared Core):** ~$18.00 / month
- **Cloud Run Compute (Avg 1 instance active):** ~$25.00 / month
- **Cloud KMS & Secret Manager:** ~$1.50 / month
- **Cloud Load Balancer & Managed TLS:** ~$18.00 / month
- **Cloud Storage (Backups & Audit Logs):** ~$2.50 / month
- **Cloud Logging & Monitoring:** ~$5.00 / month
- **Estimated Total Stage 1 Monthly Cost:** **~$70.00 / month**

### Stage 2: Commercial Launch & Growth (5,000 Active Users)
High availability database with auto-scaling compute:
- **Cloud SQL PostgreSQL (Enterprise HA Dual-Zone, 2 vCPU, 8 GB RAM, 100 GB SSD):** ~$165.00 / month
- **Cloud Run Compute (2 to 5 instances autoscaling):** ~$120.00 / month
- **Cloud KMS & Secret Manager:** ~$12.00 / month
- **Cloud Load Balancer, CDN & Egress (500 GB egress):** ~$65.00 / month
- **Cloud Storage (Daily encrypted backups & cold escrow):** ~$15.00 / month
- **Cloud Monitoring, Metrics & SIEM Export:** ~$35.00 / month
- **Estimated Total Stage 2 Monthly Cost:** **~$412.00 / month**

### Stage 3: Enterprise Scale (50,000 Active Users)
Multi-zone distributed clustering with dedicated connection pooling:
- **Cloud SQL PostgreSQL (Enterprise Plus, 8 vCPU, 32 GB RAM, 500 GB SSD, Read Replicas):** ~$780.00 / month
- **Cloud Run Compute (10 to 25 autoscaled instances):** ~$650.00 / month
- **Cloud KMS Hardware Security Module (Cloud HSM Keys):** ~$85.00 / month
- **Cloud Armor (WAF, DDoS Protection, Rate Limiting):** ~$125.00 / month
- **Cloud CDN, Load Balancing & Egress (5 TB egress):** ~$420.00 / month
- **Datadog / Cloud Operations Suite (APM, Logging, Alerting):** ~$220.00 / month
- **Estimated Total Stage 3 Monthly Cost:** **~$2,280.00 / month**

---

## 3. Cost-Optimization Recommendations
1. **Developer Edition for Initial Beta:** Keep Cloud SQL on Developer / shared core tier until customer concurrency reaches 1,000 daily active users.
2. **Scale-to-Zero Compute:** Configure Cloud Run with `min-instances: 1` during business hours and `min-instances: 0` during development phases to eliminate idle compute spend.
3. **Storage Lifecycle Policies:** Set automatic 30-day migration to Coldline and 90-day deletion for transient audit/usage telemetry.
