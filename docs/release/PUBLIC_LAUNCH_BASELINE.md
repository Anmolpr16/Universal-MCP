# MARCO-POLIT v0.1.0-alpha.1 — Public Launch Baseline

## Executive Summary
MARCO-POLIT is an enterprise-grade Universal AI Connectivity, Intelligence, and Digital Work Platform designed to unify AI model providers, applications, Model Context Protocol (MCP) servers, and credential vaults behind strict multi-tenant isolation, envelope encryption, and role-based access control (RBAC).

This document establishes the official **Public Launch Baseline** for version `v0.1.0-alpha.1`, detailing the public web presence, safe interactive demo specifications, security posture, and zero-budget Google Cloud deployment parameters.

---

## 1. Scope & Architecture
- **Frontend**: React 19 + TypeScript + Tailwind CSS, built with Vite and packaged for static delivery via Firebase Hosting (Spark Plan, ₹0/month).
- **Backend (Development & Production Reference)**: Node.js + Express + TypeScript, supporting both local embedded SQLite/PGLite development and hosted Cloud SQL PostgreSQL with Row Level Security (RLS).
- **Cryptography**: AES-256-GCM envelope encryption with per-secret data encryption keys (DEKs) and authenticated additional data (AAD) bound to workspace IDs.
- **MCP Gateway**: Secure gateway enforcing tenant boundaries, approval gates, session hijacking protection, and immediate Personal Access Token (PAT) revocation.

---

## 2. Public Website Structure
The public-facing web portal provides transparent access to:
1. **Home / Landing Page**: Core value proposition, multi-tenant workspace isolation overview, and quick sandbox evaluation entry.
2. **Product Overview**: Detailed breakdown of models, tools, connectors, workflows, and credential vaults.
3. **Architecture Overview**: Deep-dive into zero-trust gatewaying, envelope vault, and database isolation.
4. **Integrations Page**: Supported AI providers (Gemini, OpenAI, Anthropic, Ollama) and MCP servers.
5. **Security & Compliance**: Zero-knowledge credential handling, RBAC matrix, audit logging, and SSRF egress defense.
6. **Developer Documentation**: API reference, CLI integration guides, and self-hosted runbooks.
7. **Roadmap**: Planned modules for enterprise federation, advanced agent workflows, and cost governance.
8. **Contact & Support**: Support channels, incident reporting, and compliance inquiries.

---

## 3. Safe Interactive Demo Mode
To allow prospective users and auditors to evaluate MARCO-POLIT without exposing real credentials or requiring financial accounts:
- **Synthetic Data Engine**: Operates entirely on mock workspaces, simulated model connections, and virtual MCP servers.
- **Visual Labelling**: All interactive demo features carry prominent badges identifying them as **[SIMULATED DEMO]**.
- **Key Protection**: Real customer API keys are never requested, accepted, transmitted, or stored during demo operations.

---

## 4. Quality & Verification Status
- **Test Suite**: 27 rigorous automated tests (`node:test`) covering auth, RBAC, billing, MCP gateway, egress guards, KMS envelope encryption, RLS policies, and backup integrity. All tests passed with 0 failures.
- **TypeScript & Build**: Clean compilation via `tsc --noEmit` and production bundling via `vite build`.
- **Security Scans**: Static analysis confirms zero hardcoded secrets, robust CSRF protection, secure CSP headers, and strict input validation via Zod.
