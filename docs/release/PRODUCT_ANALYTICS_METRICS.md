# MARCO-POLIT — Product Analytics & Privacy-Safe Launch Metrics

**Privacy Boundary Principle:** Product metrics measure platform adoption and operational friction **without collecting sensitive personal content**. Workspace audit logs (`audit_logs`) remain strictly separate from product analytics and never leak Vault secrets, document bodies, AI prompts, or third-party credentials.

---

## 1. Core Activation, Reliability & Commercial Metrics (Part 15)

| Metric | Exact Definition | Operational Source Table | Sensitive Data Excluded |
| :--- | :--- | :--- | :--- |
| **Signup Completion Rate** | Accounts created (`users`) divided by registration attempts | `users`, `audit_logs` (`auth.registered`) | Passwords, emails stripped from aggregate analytics |
| **Onboarding Completion Rate** | Workspaces completing Vault key -> Connector -> First Read/Tool run within 7 days | `vault_credentials`, `connected_apps`, `tool_executions` | Secret values, label text, tool payloads |
| **First Integration Connected** | Time from signup to first `connector.connected` event | `connected_apps` (`created_at`) | OAuth tokens / Vault secrets |
| **First Successful Tool Execution** | Time from signup to first `tool_executions.status = 'succeeded'` | `tool_executions` (`status`, `created_at`) | Input arguments, output previews |
| **AI Model Request Success Rate** | `1 - (intelligence.run_failed / total intelligence runs)` | `audit_logs`, `usage_events` | Prompt text, completion output |
| **Workflow Run Completion Rate** | `workflow_executions` with `status = 'completed'` vs `'failed'` | `workflow_executions` (`status`) | Step outputs, payloads |
| **Approval Pause Conversion** | Percentage of `tool_approvals` granted vs rejected vs abandoned | `tool_approvals` (`status`) | Tool arguments |
| **Workspace Retention (W1 / M1)** | Workspaces recording >= 1 active session or tool execution in Week 1 / Month 1 | `user_sessions`, `usage_events` | PII |
| **Free -> Paid Plan Conversion** | Workspaces upgrading from `free` to `plus`/`team`/`enterprise` with settled invoice | `subscriptions`, `invoices` (`status = 'paid'`) | Payment method tokens |
| **Support & Incident Volume** | Weekly count of `support_feedback` by `category` and open `SEV-1/2/3` incidents | `support_feedback` (`category`, `status`) | Ticket body details excluded from aggregate dashboards |

---

## 2. Privacy Rules for Future Telemetry Integration

1. If an external product analytics tool (e.g., PostHog self-hosted / Plausible) is ever added in Stage 3+:
   - Never capture session replay DOM inputs on Vault secret fields, API keys, passwords, or Workspace Docs.
   - Hash workspace/user IDs with a salt before emitting analytics events.
   - Honor opt-out / consent preferences per EEA ePrivacy / UK PECR and DPDP Act rules before setting any non-essential analytics cookies.
   - Today (`0.1.0-alpha.1`), **zero third-party analytics scripts or non-essential cookies are loaded**.
