# MARCO-POLIT — International Compliance Jurisdiction Matrix & Launch Age Policy

**Status:** Draft Governance Framework (Pending Legal Counsel Sign-Off Before Public Launch)  
**Product:** MARCO-POLIT (`marco-polit-platform` `0.1.0-alpha.1`)

> **Important Truthfulness Disclaimer:** This document establishes an engineering and compliance evaluation matrix. **It does not constitute legal advice or a claim of worldwide legal compliance.** MARCO-POLIT must NOT claim global compliance based solely on an Indian legal review, and must NOT enable public sign-ups in restricted jurisdictions until local legal notices, transfer mechanisms, and operator entity details are finalized.

---

## 1. Jurisdiction Evaluation Matrix (Part 6.8)

| Jurisdiction | Applicable Frameworks | Key Requirements Affecting MARCO-POLIT | Current Implemented Engineering Controls | Required Before Accepting Public Users in Region |
| :--- | :--- | :--- | :--- | :--- |
| **India** | Digital Personal Data Protection (DPDP) Act 2023 & DPDP Rules; IT Act Sec. 43A / 72A; CERT-In Directions (2022) | Consent-based lawful processing; clear itemized privacy notice; Data Principal access, correction, erasure, and grievance redressal rights; verifiable parental consent for children (<18); 6-hour CERT-In cyber-incident reporting & 180-day log retention in India (if threshold applies). | Self-service Account Profile Edit (`PATCH /api/v1/account`), JSON Data Export (`GET /api/v1/account/export`), Account Deletion (`DELETE /api/v1/account`), AES-256-GCM encrypted `MARCO-POLIT Vault`, append-only audit logs, 18+ age gate (`confirmAdultAge`). | Legal counsel sign-off on `legal/PRIVACY_POLICY_DRAFT.md`, appointment of named Grievance Officer & contact email, 180-day immutable security log sink, and age/parental verification decision if under-18 access is ever opened. |
| **European Economic Area (EEA)** | GDPR (Regulation (EU) 2016/679) & ePrivacy Directive | Lawful basis per processing activity (Art. 6); GDPR-compliant Data Processing Addendum (DPA Art. 28) for Org tenants; subprocessor transparency; Standard Contractual Clauses (SCCs) / Transfer Impact Assessment for cross-border transfers; Data Subject Rights (access, rectification, erasure, portability, objection); strict cookie consent for non-essential analytics; EU representative (Art. 27) unless exempt. | Strictly necessary HttpOnly auth cookie only (zero third-party tracking cookies); draft DPA (`legal/DATA_PROCESSING_AGREEMENT_DRAFT.md`); subprocessor list (`legal/PRIVACY_DATA_INVENTORY_AND_SUBPROCESSORS.md`); JSON portability export & deletion. | Finalized SCCs & Transfer Impact Assessments with cloud/AI subprocessors, EU Art. 27 applicability check by counsel, finalized GDPR Privacy Policy & signed DPA execution flow. |
| **United Kingdom** | UK GDPR, Data Protection Act 2018, PECR | Equivalent rights/basis obligations to EU GDPR; UK International Data Transfer Agreement (IDTA) or UK Addendum to EU SCCs; ICO fee/registration check if applicable; UK representative check. | Same core data-rights APIs, strict cookie minimalism, encrypted Vault isolation. | UK counsel review of IDTA/UK Addendum and UK Privacy Policy disclosures. |
| **United States** | State privacy statutes (e.g., CCPA/CPRA, VCDPA, CPA, CTDPA, TDPSA where thresholds apply); FTC Act Sec. 5 (truthful marketing/security claims); COPPA (<13 federal rule, <16/+ consent rules in state laws) | Accurate non-deceptive representation of security, pricing, and supported integrations; no sale/sharing of personal data without opt-out mechanisms; consumer deletion/access rights; breach notification per state laws. | Strict truthfulness policy in UI (`AuthScreen`, `ConnectorsView`, `BillingView`, `/api/v1/status`); zero ad-tech data selling; account export/delete APIs. | State-by-state threshold & breach-notification playbook sign-off; explicit consumer Terms & Arbitration/Governing Law clarity. |
| **Other Regions** | Local privacy, tax/VAT, export-control, and consumer-protection laws | Only open public registration/billing in countries explicitly reviewed for tax, privacy, and sanctioned-party restrictions. | Billing live checkout blocked pre-GA (`feature.live_billing.enabled = false`). | Geo-restriction or staged country allowlist prior to Stage 3/4 public rollout. |

---

## 2. Cross-Border Data Flows & Subprocessor Boundaries

- **User-Controlled AI Egress:** MARCO-POLIT only sends prompts or tool inputs to external AI providers (Google Gemini, OpenAI, Anthropic, or custom HTTPS endpoints) configured inside the user's workspace.
- **No Unreviewed Ad/Telemetry Trackers:** MARCO-POLIT sets no advertising or cross-site tracking cookies and forwards no Vault secrets, document bodies, or AI prompt contents to third-party analytics services.
- **Contractual Safeguards Required Pre-GA:** Execute DPAs (with SCCs / UK IDTA where cross-border transfers occur) with hosting infrastructure, managed PostgreSQL/Redis providers, transactional email providers, and payment processors before onboarding external customers.

---

## 3. Initial Launch Age Eligibility & Operator Authority Policy (Part 6.9)

1. **Initial Public Launch Policy — Adults (18+) Only:**
   - MARCO-POLIT is **not marketed to children or minors** and does not accept accounts from users under 18 years of age at initial launch.
   - This satisfies India's DPDP Act (which defines a child as an individual under 18 and imposes strict verifiable parental consent and anti-tracking/profiling rules) while keeping commercial contracting legally valid across India, EEA/UK, and US jurisdictions.
2. **Server-Side Enforcement Implemented Today:**
   - `POST /api/v1/auth/register` rejects registration without explicit `confirmAdultAge === true` (`400 AGE_CONFIRMATION_REQUIRED`) and records `age_confirmed_at` on the `users` table (`server/db.ts`, `server/app.ts`).
   - Registration UI (`src/components/AuthScreen.tsx`) includes a mandatory, unchecked confirmation checkbox (`#auth-confirm-age`).
   - Future Stage 2/3 roadmap (if younger users are ever supported later): isolate minor accounts behind verified parental consent workflows and non-commercial restricted workspaces rather than self-asserted checkboxes.
3. **Platform Owner & Legal Contracting Authority Rule:**
   - If the platform founder or operator is **under 18**, that individual must **not** sign cloud hosting, payment gateway, Merchant of Record, domain, or customer commercial contracts in their own name or with inaccurate age/identity details.
   - An appropriately authorized adult (age 18+) or duly incorporated legal entity (e.g., Private Limited / LLP / Corporation) must execute all vendor/payment/customer agreements and assume legal and fiduciary compliance responsibility.
