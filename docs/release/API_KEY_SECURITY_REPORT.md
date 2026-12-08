# API Key & Personal Access Token Security Report — MARCO-POLIT Platform

## 1. Credential Lifecycle
- **Generation:** Cryptographically secure random generation with high entropy.
- **Storage:** Only salted cryptographic hashes (SHA-256) of API keys and PATs are persisted in the database. Plaintext keys are shown to the user exactly once upon creation.
- **Revocation:** Immediate revocation supported via UI and API endpoints, propagating instantly across active MCP gateway sessions.
