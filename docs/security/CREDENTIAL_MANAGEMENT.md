# Credential Management Policy — MARCO-POLIT Platform

## 1. Secrets Handling Architecture
All API keys, OAuth tokens, personal access tokens (PATs), and AI model credentials are encrypted using an AES-256-GCM envelope encryption architecture managed by `server/kms.ts` and `server/vault.ts`:
- **Data Encryption Keys (DEKs):** A unique, cryptographically random 256-bit DEK is generated per secret. DEKs are never persisted in plaintext.
- **Key Encryption Keys (KEKs):** KEKs are derived via HKDF-SHA256 from the active KMS Master Key bound to workspace context (`marco-polit-vault-kek:v{version}:{workspaceId}`).
- **Authenticated Additional Data (AAD):** Every AES-256-GCM cipher and DEK wrap binds strict AAD consisting of `{workspaceId}:{credentialId}:{provider}`. Ciphertexts cannot be decrypted if tampered with or presented in a different workspace.

## 2. Key Lifecycle & Managed KMS
- **KMS Provider Abstraction:** `ManagedKmsService` supports active and retired key versions with automatic version tracking.
- **Role-Based Access Control:** Only authenticated platform operators (`isOperator: true`) can trigger key rotation, export escrow packages, or flag compromised key versions. Ordinary tenant users have zero access to KMS management APIs or master keys.
- **Zero-Plaintext DEK Re-Wrapping:** When a KEK version is rotated, credentials can be upgraded via `rewrapSecretEnvelope()` which un-wraps and re-wraps the DEK without decrypting or exposing the underlying plaintext secret.
- **Key Compromise Response:** Compromised keys are marked via `markKeyCompromised(version)`, immediately causing the system to fail closed and refuse to decrypt or encrypt data with the compromised key version.

## 3. Dual-Custody Escrow & Disaster Recovery
- **Escrow Packaging:** Multi-version master keys are exported into a tamper-evident, SHA-256 integrity-verified escrow package encrypted with PBKDF2 (100,000 iterations, SHA-256) and AES-256-GCM.
- **Recovery Drill:** Escrow bundles can be imported into fresh isolated KMS instances during disaster recovery drills, restoring historical decryption capabilities without security bypasses.
- **No Plaintext Leaks:** All audit and error logging routes sanitize input through `scrubAuditMetadata()`, redacting API keys, passwords, DEKs, and session tokens.
