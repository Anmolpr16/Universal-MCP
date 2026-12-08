# MARCO-POLIT v0.1.0-alpha.1 — Public Demo Specification

## Overview
The MARCO-POLIT Public Demo is a fully interactive, client-and-server simulated environment designed for evaluators, security reviewers, and potential enterprise customers to test platform capabilities safely without provisioning paid infrastructure or inputting real production secrets.

---

## Demonstrated Capabilities

### 1. Workspace Creation & Switching
- Users can create isolated personal or organizational workspaces (e.g., Engineering, Design, Finance).
- Demonstrates tenant boundary enforcement and membership role scoping.

### 2. AI Provider Connections
- View and configure virtual API connections for Gemini, Anthropic, OpenAI, and local models.
- Demonstrates model routing, tier-based token quotas, and fallback handling.

### 3. MCP Server Connections
- Connect to Model Context Protocol servers (Filesystem, Postgres, GitHub, Slack).
- Demonstrates capability negotiation, tool discovery, and connection state monitoring.

### 4. Tool Permissions & Execution
- Review granular tool permission policies (Read-only, Approval Required, Blocked).
- Test simulated tool executions with audit tracking and safety guardrails.

### 5. Usage Tracking & Analytics
- Inspect token consumption metrics, active session counts, and cost-per-workspace charts.

### 6. Audit History
- Real-time immutable event log recording workspace actions, credential accesses, policy changes, and auth events with sensitive metadata scrubbing.

### 7. Subscription & Billing Screens
- Explore simulated Spark (Free), Pro ($49/mo), and Enterprise tiers, seat allocation controls, and invoice history.

---

## Safety Guarantees
- **Synthetic Data Only**: All records, tokens, and audit trails are seeded or generated dynamically.
- **No Real API Keys**: The demo interface explicitly blocks production secret entry and simulates credential storage via local state encryption.
- **Prominent Labelling**: Every interactive screen includes clear visual indicators: `[SAFE DEMO ENVIRONMENT - SYNTHETIC DATA]`.
