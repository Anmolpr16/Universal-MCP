# Incident Response Plan — MARCO-POLIT Platform

## 1. Incident Categories & Severity
Covers 12 mandatory incident categories (Cross-tenant exposure, API key compromise, Account takeover, Auth failure, Database outage, MCP gateway compromise, Malicious connector, Billing incident, Data loss, DDoS, Model outage, Privacy/regulatory incident).

## 2. Response Workflow
1. **Detection & Triage:** Automated monitoring alerts + operator escalation.
2. **Containment:** Revoke credentials, suspend accounts, apply traffic blocks, or toggle global kill switches.
3. **Eradication & Recovery:** Patch vulnerability, restore from verified backups, rotate secrets.
4. **Post-Incident Review:** Root-cause analysis (RCA), preventive fixes, and regression tests.
