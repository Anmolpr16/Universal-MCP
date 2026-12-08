# Threat Model — MARCO-POLIT Platform

## 1. STRIDE Analysis
- **Spoofing:** Mitigated via scrypt password hashing, session tokens, and cryptographic fingerprinting.
- **Tampering:** Mitigated via parameterized SQL queries, input validation, and envelope encryption.
- **Repudiation:** Mitigated via immutable workspace audit logs.
- **Information Disclosure:** Mitigated via strict tenant isolation and SSRF egress guards.
- **Denial of Service:** Mitigated via rate limiting and IP traffic restriction rules.
- **Elevation of Privilege:** Mitigated via RBAC role checks (`enforceWorkspaceTenant` / `assertOperatorAuthorized`).
