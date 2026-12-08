# Independent Cryptographic & KMS Review — MARCO-POLIT Platform

**Review Date:** December 7, 2026  
**Auditor:** Independent Cryptographic Review  
**Evaluated Code:** `server/kms.ts`, `server/vault.ts`, `tests/postgres-and-kms.test.ts`  
**Classification:** Pre-GA Security Audit

---

## 1. Actual KMS Provider & Implementation Reality Check

### Current Implementation Status
- **Current Runtime Provider:** **Software-Emulated Cryptographic KMS Engine** (`ManagedKmsService` in `server/kms.ts`).
- **Cloud KMS Integration Readiness:** The codebase implements the `KmsProvider` interface designed to bind with Google Cloud KMS (`projects/*/locations/*/keyRings/*/cryptoKeys/*`) and AWS KMS (`arn:aws:kms:*`) via environment configuration.
- **Truthfulness Finding:** The current sandbox and local test environment **does not connect to a live hardware security module (HSM) or live cloud KMS instance**. It operates on a validated cryptographic software emulation backed by Node.js native `crypto`. No claims of live cloud hardware KMS protection should be made until Cloud KMS API credentials are confirmed in production.

---

## 2. KEK and DEK Cryptographic Lifecycle

```
┌────────────────────────────────────────────────────────┐
│                   Managed KMS Service                  │
│       Master Key Material (Versioned: v1, v2, ...)     │
└──────────────────────────┬─────────────────────────────┘
                           │ HKDF-SHA256(Salt, Info: workspaceId)
                           ▼
               Key Encryption Key (KEK)
              (Per-tenant, per-key-version)
                           │
                           ▼ AES-256-GCM Wrap (with Tenant AAD)
               Wrapped Data Encryption Key (DEK)
                           ▲
                           │ AES-256-GCM Decrypt (with Tenant AAD)
               Unique 256-bit DEK per Secret
                           │
                           ▼
              Plaintext Credential / API Token
```

### Key Separation & Zero-Plaintext Re-wrapping
1. **DEK Isolation:** Each credential generates a random 32-byte DEK. Plaintext secrets are encrypted solely with the DEK using AES-256-GCM and workspace AAD (`{workspaceId}:{credentialId}:{provider}`).
2. **KEK Binding:** KEKs are derived using HKDF-SHA256 from the master key version and workspace UUID, ensuring cryptographic domain separation between tenants.
3. **Re-Wrapping During Rotation:** When an operator rotates the KMS master key from `v1` to `v2`, `rewrapSecretEnvelope()`:
   - Unwraps the DEK using `KEK_v1`.
   - Wraps the DEK with a new IV using `KEK_v2`.
   - Leaves the ciphertext untouched.
   - Plaintext secret is never decrypted or exposed in memory.

---

## 3. Passphrase-Based Escrow Derivation & Cryptographic Parameters

The escrow derivation parameters in `server/kms.ts` were audited against NIST SP 800-132 and OWASP Password Storage Guidelines:

| Parameter | Implemented Value | Cryptographic Standard Compliance |
|---|---|---|
| **KDF Algorithm** | PBKDF2-HMAC-SHA256 | Compliant with NIST SP 800-132. |
| **Iteration Count** | 100,000 iterations | Compliant with OWASP recommendation for PBKDF2-HMAC-SHA256 (minimum 100,000 rounds). |
| **Salt Length** | 128 bits (16 bytes, cryptographically random) | Exceeds NIST 128-bit minimum recommendation. |
| **Cipher Algorithm** | AES-256-GCM | Authenticated encryption with 96-bit random IV and 128-bit authentication tag. |
| **Authenticated Data (AAD)** | `marco-polit-kms-escrow-v1` | Binds escrow format version to cipher auth tag. |
| **Integrity Checksum** | SHA-256 of encrypted payload | Detects corruption before decipher attempt. |
| **Minimum Passphrase** | 16 characters enforced | Mitigates brute-force dictionary attacks. |

---

## 4. Test Verification Summary

All KMS controls were verified through automated tests in `tests/postgres-and-kms.test.ts`:
1. **Unauthorized Access Rejection:** Regular users (`isOperator: false`) attempting to rotate keys or export escrow packages are rejected with `KmsAuthorizationError` (403).
2. **Key Rotation & DEK Re-Wrapping:** Successfully rotated from version 1 to 2; verified ciphertext equivalence and successful decryption under new KEK.
3. **Escrow Tamper Detection:** Modified bytes or tampered SHA-256 checksums are immediately rejected.
4. **Isolated Disaster Recovery:** An unseeded KMS instance successfully restored all keys from the escrow bundle and decrypted pre-existing envelopes.
5. **Compromised Key Handling:** Keys marked as compromised via `markKeyCompromised()` fail closed (`KmsCompromisedKeyError`).
6. **Zero Plaintext Leaks:** Verified that neither master keys, DEKs, nor plaintext secrets appear in audit logs or exception payloads.
