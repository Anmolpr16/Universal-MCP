# Release Notes — MARCO-POLIT Platform v0.1.0-alpha.1

## Overview
MARCO-POLIT Platform v0.1.0-alpha.1 introduces enterprise-grade AI orchestration, secure multi-tenant workspaces, remote MCP gateway bridging, cryptographic credential vaulting, and comprehensive incident response emergency controls.

## What's New
- **Multi-Tenant Workspaces & RBAC:** Granular workspace isolation with Owner, Admin, Editor, and Viewer roles.
- **Encrypted Credential Vault:** AES-256-GCM authenticated encryption bound to workspace tenant IDs preventing cross-tenant ciphertext reuse.
- **MCP Gateway & Remote Tool Bridge:** Secure Model Context Protocol integration supporting tool discovery, approval gates, and session revocation.
- **Billing & Seat Management:** Robust subscription tiers with idempotent checkout webhooks and seat allocation enforcement.
- **Incident Response & Emergency Controls:** Platform operator bootstrap, immediate account suspension, traffic restriction IP/CIDR blocking, and global feature kill switches.

## Bug Fixes & Improvements
- Added strict SSRF egress guard blocking private IP ranges, loopback, and metadata endpoints.
- Enhanced audit log redaction removing bearer tokens and sensitive API keys.
