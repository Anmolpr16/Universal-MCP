import type {
  ApiKeyItem,
  AuditLogEntry,
  BillingSummaryPayload,
  CustomToolItem,
  FeatureFlagItem,
  MarketplaceItem,
  McpBridgeItem,
  McpSessionItem,
  ModelCatalogueItem,
  ModelConfigItem,
  ModelProviderId,
  MonitorSnapshotPayload,
  RiskLevel,
  RoleDefinition,
  ServiceStatusPayload,
  SessionInfo,
  SupportFeedbackItem,
  ToolApprovalItem,
  ToolDescriptor,
  ToolExecutionItem,
  UserProfile,
  VaultCredentialMeta,
  WorkflowDefinitionItem,
  WorkflowRunItem,
  WorkflowStep,
  WorkspaceDoc,
  WorkspaceInvitation,
  WorkspaceMember,
  WorkspacePolicy,
  WorkspaceRole,
  WorkspaceSummary,
  WorkspaceType,
  WorkspaceUseCase,
} from '../types';

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-Requested-With', 'MARCO-POLIT-Web');
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });

  let payload: unknown = null;
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    payload = await res.json();
  }

  if (!res.ok) {
    const errObj = (payload ?? {}) as { error?: string; code?: string };
    throw new ApiError(
      errObj.error ?? `Request failed (${res.status})`,
      res.status,
      errObj.code
    );
  }

  return payload as T;
}

export interface AuthSessionPayload {
  user: UserProfile;
  activeWorkspace: WorkspaceSummary | null;
  workspaces: WorkspaceSummary[];
  sessionId?: string;
}

export const api = {
  getSession: () =>
    request<AuthSessionPayload & { authenticated: boolean }>('/api/v1/auth/session'),

  getMe: () => request<AuthSessionPayload>('/api/v1/auth/me'),

  register: (body: {
    email: string;
    displayName: string;
    password: string;
    useCase: WorkspaceUseCase;
    confirmAdultAge: boolean;
  }) =>
    request<AuthSessionPayload>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  login: (body: { email: string; password: string }) =>
    request<AuthSessionPayload>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  logout: () =>
    request<{ loggedOut: boolean }>('/api/v1/auth/logout', {
      method: 'POST',
    }),

  rotateSession: () =>
    request<{ sessionId: string; rotatedAt: string }>('/api/v1/auth/rotate', {
      method: 'POST',
    }),

  getSessions: () => request<{ sessions: SessionInfo[] }>('/api/v1/auth/sessions'),

  revokeSession: (sessionId: string) =>
    request<{ revoked: boolean; sessionId: string }>(
      `/api/v1/auth/sessions/${encodeURIComponent(sessionId)}/revoke`,
      { method: 'POST' }
    ),

  getRoles: () => request<{ roles: RoleDefinition[] }>('/api/v1/rbac/roles'),

  createWorkspace: (body: {
    name: string;
    workspaceType: WorkspaceType;
    useCase: WorkspaceUseCase;
  }) =>
    request<{ workspace: WorkspaceSummary; workspaces: WorkspaceSummary[] }>(
      '/api/v1/workspaces',
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    ),

  switchWorkspace: (workspaceId: string) =>
    request<{ activeWorkspace: WorkspaceSummary; workspaces: WorkspaceSummary[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/switch`,
      { method: 'POST' }
    ),

  getMembers: (workspaceId: string) =>
    request<{ members: WorkspaceMember[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members`
    ),

  getInvitations: (workspaceId: string) =>
    request<{ invitations: WorkspaceInvitation[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/invitations`
    ),

  createInvitation: (workspaceId: string, body: { email: string; role: WorkspaceRole }) =>
    request<{ invitation: WorkspaceInvitation; inviteCode: string }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/invitations`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    ),

  acceptInvitation: (inviteCode: string) =>
    request<{ activeWorkspace: WorkspaceSummary; workspaces: WorkspaceSummary[] }>(
      '/api/v1/invitations/accept',
      {
        method: 'POST',
        body: JSON.stringify({ inviteCode }),
      }
    ),

  updateMemberRole: (workspaceId: string, memberId: string, role: WorkspaceRole) =>
    request<{ updated: boolean }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(memberId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      }
    ),

  removeMember: (workspaceId: string, memberId: string) =>
    request<{ removed: boolean }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(memberId)}`,
      { method: 'DELETE' }
    ),

  getVaultCredentials: (workspaceId: string) =>
    request<{ credentials: VaultCredentialMeta[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/vault`
    ),

  createVaultCredential: (
    workspaceId: string,
    body: {
      provider: string;
      label: string;
      credentialType: 'ai_api_key' | 'app_api_key' | 'oauth_token' | 'mcp_token';
      scope: 'personal' | 'shared_workspace' | 'org_managed';
      secret: string;
    }
  ) =>
    request<{ credential: VaultCredentialMeta }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/vault`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    ),

  rotateVaultCredential: (workspaceId: string, credentialId: string, secret: string) =>
    request<{ rotated: boolean; maskedHint: string; keyVersion: number }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/vault/${encodeURIComponent(credentialId)}/rotate`,
      {
        method: 'POST',
        body: JSON.stringify({ secret }),
      }
    ),

  revokeVaultCredential: (workspaceId: string, credentialId: string) =>
    request<{ revoked: boolean }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/vault/${encodeURIComponent(credentialId)}`,
      { method: 'DELETE' }
    ),

  getAuditLogs: (workspaceId: string, params?: { q?: string; outcome?: string }) => {
    const query = new URLSearchParams();
    if (params?.q) query.set('q', params.q);
    if (params?.outcome && params.outcome !== 'all') query.set('outcome', params.outcome);
    const qs = query.toString();
    return request<{ logs: AuditLogEntry[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/audit${qs ? `?${qs}` : ''}`
    );
  },

  updateAccountProfile: (displayName: string) =>
    request<{ user: UserProfile }>('/api/v1/account', {
      method: 'PATCH',
      body: JSON.stringify({ displayName }),
    }),

  exportAccountData: () => request<Record<string, unknown>>('/api/v1/account/export'),

  deleteAccount: (password: string) =>
    request<{ deleted: boolean }>('/api/v1/account', {
      method: 'DELETE',
      body: JSON.stringify({ password }),
    }),

  seedSandboxTenants: () =>
    request<{
      seeded: boolean;
      tenants: Array<{ email: string; displayName: string; password: string }>;
    }>('/api/v1/sandbox/seed', { method: 'POST' }),

  // Models & Intelligence
  getModelCatalogue: () => request<{ catalogue: ModelCatalogueItem[] }>('/api/v1/models/catalogue'),

  getModels: (workspaceId: string) =>
    request<{ models: ModelConfigItem[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/models`
    ),

  createModelConfig: (
    workspaceId: string,
    body: {
      provider: ModelProviderId;
      modelId: string;
      displayName: string;
      credentialId?: string | null;
      endpointUrl?: string | null;
      systemInstruction?: string;
      isDefault?: boolean;
    }
  ) =>
    request<{ model: ModelConfigItem }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/models`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  deleteModelConfig: (workspaceId: string, modelConfigId: string) =>
    request<{ deleted: boolean }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/models/${encodeURIComponent(modelConfigId)}`,
      { method: 'DELETE' }
    ),

  runIntelligence: (
    workspaceId: string,
    body: {
      prompt: string;
      modelConfigId?: string | null;
      systemInstruction?: string;
      executeToolName?: string;
      executeToolInput?: Record<string, unknown>;
    }
  ) =>
    request<{
      completion: { text: string; provider: ModelProviderId; modelId: string; latencyMs: number };
      toolResult: unknown;
    }>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/intelligence/run`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Marketplace, Connectors, Docs & Tools
  getMarketplace: (workspaceId: string) =>
    request<{ marketplace: MarketplaceItem[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/marketplace`
    ),

  connectApp: (workspaceId: string, body: { connectorKey: string; credentialId?: string | null }) =>
    request<{ connector: Record<string, unknown> }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/connectors`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  disconnectApp: (workspaceId: string, connectorKey: string) =>
    request<{ disconnected: boolean }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/connectors/${encodeURIComponent(connectorKey)}`,
      { method: 'DELETE' }
    ),

  getDocs: (workspaceId: string) =>
    request<{ docs: WorkspaceDoc[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/docs`
    ),

  createDoc: (workspaceId: string, body: { title: string; content: string }) =>
    request<{ doc: WorkspaceDoc }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/docs`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  deleteDoc: (workspaceId: string, docId: string) =>
    request<{ deleted: boolean }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/docs/${encodeURIComponent(docId)}`,
      { method: 'DELETE' }
    ),

  getTools: (workspaceId: string) =>
    request<{ tools: ToolDescriptor[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/tools`
    ),

  updateToolPermissions: (
    workspaceId: string,
    toolName: string,
    body: { enabled: boolean; requireApproval: boolean }
  ) =>
    request<{ updated: boolean }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/tools/${encodeURIComponent(toolName)}/permissions`,
      { method: 'PATCH', body: JSON.stringify(body) }
    ),

  executeTool: (
    workspaceId: string,
    body: { toolName: string; input: Record<string, unknown>; approvedByApprovalId?: string }
  ) =>
    request<
      | { status: 'pending_approval'; approvalId: string; toolName: string; riskLevel: RiskLevel }
      | { status: 'succeeded'; executionId: string; toolName: string; output: unknown; durationMs: number }
    >(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/tools/execute`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getApprovals: (workspaceId: string) =>
    request<{ approvals: ToolApprovalItem[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/approvals`
    ),

  decideApproval: (workspaceId: string, approvalId: string, decision: 'approve' | 'reject') =>
    request<{ status: string; approvalId: string; execution?: unknown }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/approvals/${encodeURIComponent(approvalId)}/decide`,
      { method: 'POST', body: JSON.stringify({ decision }) }
    ),

  getExecutions: (workspaceId: string) =>
    request<{ executions: ToolExecutionItem[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/executions`
    ),

  getCustomTools: (workspaceId: string) =>
    request<{ customTools: CustomToolItem[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/custom-tools`
    ),

  createCustomTool: (
    workspaceId: string,
    body: {
      name: string;
      description: string;
      httpMethod: string;
      endpointUrl: string;
      riskLevel: RiskLevel;
      credentialId?: string | null;
      inputSchema?: Record<string, unknown>;
    }
  ) =>
    request<{ customTool: CustomToolItem }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/custom-tools`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  deleteCustomTool: (workspaceId: string, customToolId: string) =>
    request<{ deleted: boolean }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/custom-tools/${encodeURIComponent(customToolId)}`,
      { method: 'DELETE' }
    ),

  // Workflows
  getWorkflows: (workspaceId: string) =>
    request<{ workflows: WorkflowDefinitionItem[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/workflows`
    ),

  createWorkflow: (
    workspaceId: string,
    body: { name: string; description: string; steps: WorkflowStep[] }
  ) =>
    request<{ workflow: WorkflowDefinitionItem }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/workflows`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  deleteWorkflow: (workspaceId: string, workflowId: string) =>
    request<{ deleted: boolean }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/workflows/${encodeURIComponent(workflowId)}`,
      { method: 'DELETE' }
    ),

  getWorkflowRuns: (workspaceId: string) =>
    request<{ runs: WorkflowRunItem[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/workflows/runs`
    ),

  runWorkflow: (workspaceId: string, workflowId: string, idempotencyKey?: string) =>
    request<{ idempotentReplay: boolean; run: WorkflowRunItem }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/workflows/${encodeURIComponent(workflowId)}/run`,
      { method: 'POST', body: JSON.stringify({ idempotencyKey }) }
    ),

  // MCP Gateway & Bridge
  getMcpSessions: (workspaceId: string) =>
    request<{ sessions: McpSessionItem[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/mcp/sessions`
    ),

  revokeMcpSession: (workspaceId: string, sessionId: string) =>
    request<{ revoked: boolean }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/mcp/sessions/${encodeURIComponent(sessionId)}/revoke`,
      { method: 'POST' }
    ),

  getMcpBridges: (workspaceId: string) =>
    request<{ bridges: McpBridgeItem[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/mcp/bridges`
    ),

  createMcpBridge: (
    workspaceId: string,
    body: { name: string; endpointUrl: string; credentialId?: string | null }
  ) =>
    request<{ bridge: McpBridgeItem }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/mcp/bridges`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  deleteMcpBridge: (workspaceId: string, bridgeId: string) =>
    request<{ deleted: boolean }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/mcp/bridges/${encodeURIComponent(bridgeId)}`,
      { method: 'DELETE' }
    ),

  // Billing & Seats
  getBilling: (workspaceId: string) =>
    request<BillingSummaryPayload>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/billing`
    ),

  createCheckout: (
    workspaceId: string,
    body: { planCode: 'free' | 'plus' | 'team' | 'enterprise'; seats?: number; idempotencyKey: string }
  ) =>
    request<{
      invoice: { id: string; planCode: string; amountCents: number; status: string };
      purchasedSeats: number;
      idempotentReplay: boolean;
    }>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/billing/checkout`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  sandboxCompleteBilling: (
    workspaceId: string,
    body: {
      eventType:
        | 'payment.succeeded'
        | 'payment.failed'
        | 'subscription.upgraded'
        | 'subscription.downgraded'
        | 'subscription.canceled';
      planCode?: string;
      purchasedSeats?: number;
      invoiceId?: string;
    }
  ) =>
    request<{ processed: boolean; status?: string }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/billing/sandbox-complete`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  allocateSeat: (workspaceId: string, userId: string) =>
    request<{ allocated: boolean; alreadySeated: boolean }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/billing/seats/allocate`,
      { method: 'POST', body: JSON.stringify({ userId }) }
    ),

  releaseSeat: (workspaceId: string, userId: string) =>
    request<{ released: boolean }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/billing/seats/${encodeURIComponent(userId)}`,
      { method: 'DELETE' }
    ),

  // Developer API Keys, Monitor, Admin Policy
  getApiKeys: (workspaceId: string) =>
    request<{ apiKeys: ApiKeyItem[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/api-keys`
    ),

  createApiKey: (workspaceId: string, body: { name: string; scopes: string[] }) =>
    request<{ apiKey: ApiKeyItem; plaintextToken: string }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/api-keys`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  revokeApiKey: (workspaceId: string, keyId: string) =>
    request<{ revoked: boolean }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/api-keys/${encodeURIComponent(keyId)}`,
      { method: 'DELETE' }
    ),

  getOpenApiSpec: () => request<Record<string, unknown>>('/api/v1/openapi.json'),

  getMonitor: (workspaceId: string) =>
    request<MonitorSnapshotPayload>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/monitor`
    ),

  getAdminPolicy: (workspaceId: string) =>
    request<{ policy: WorkspacePolicy }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/admin/policy`
    ),

  updateAdminPolicy: (
    workspaceId: string,
    body: { requireApprovalForWrites: boolean; allowCustomEgress: boolean; retentionDays: number }
  ) =>
    request<{ policy: WorkspacePolicy }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/admin/policy`,
      { method: 'PATCH', body: JSON.stringify(body) }
    ),

  getServiceStatus: () => request<ServiceStatusPayload>('/api/v1/status'),

  getFeatureFlags: (workspaceId: string) =>
    request<{ flags: FeatureFlagItem[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/feature-flags`
    ),

  getFeedback: (workspaceId: string) =>
    request<{ feedback: SupportFeedbackItem[] }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/feedback`
    ),

  submitFeedback: (
    workspaceId: string,
    body: {
      category: SupportFeedbackItem['category'];
      subject: string;
      message: string;
      consentToContact: boolean;
    }
  ) =>
    request<{ item: SupportFeedbackItem }>(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/feedback`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  getOperatorStatus: () =>
    request<{
      configuredMode: 'env' | 'claimed' | 'unclaimed';
      isPlatformAdmin: boolean;
      isOperatorSession: boolean;
      requiresEmailAllowlist: boolean;
    }>('/api/v1/operator/status'),

  bootstrapOperator: (passcode: string) =>
    request<{
      configuredMode: 'env' | 'claimed' | 'unclaimed';
      isPlatformAdmin: boolean;
      isOperatorSession: boolean;
      requiresEmailAllowlist: boolean;
    }>('/api/v1/operator/bootstrap', { method: 'POST', body: JSON.stringify({ passcode }) }),

  verifyOperator: (passcode: string) =>
    request<{
      configuredMode: 'env' | 'claimed' | 'unclaimed';
      isPlatformAdmin: boolean;
      isOperatorSession: boolean;
      requiresEmailAllowlist: boolean;
    }>('/api/v1/operator/verify', { method: 'POST', body: JSON.stringify({ passcode }) }),

  toggleOperatorFlag: (flagKey: string, enabled: boolean, reason: string) =>
    request<{ flagKey: string; enabled: boolean }>(
      '/api/v1/operator/emergency/toggle-flag',
      { method: 'POST', body: JSON.stringify({ flagKey, enabled, reason }) }
    ),

  suspendAccount: (targetUserId: string, reason: string) =>
    request<{ suspended: boolean; userId: string }>(
      '/api/v1/operator/emergency/suspend-user',
      { method: 'POST', body: JSON.stringify({ targetUserId, reason }) }
    ),

  addTrafficRestriction: (targetType: 'ip' | 'prefix', targetValue: string, reason: string) =>
    request<{ rule: Record<string, unknown> }>(
      '/api/v1/operator/emergency/traffic-restrict',
      { method: 'POST', body: JSON.stringify({ targetType, targetValue, reason }) }
    ),
};
