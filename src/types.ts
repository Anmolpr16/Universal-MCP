export type WorkspaceRole =
  | 'personal_owner'
  | 'workspace_owner'
  | 'org_admin'
  | 'billing_admin'
  | 'developer'
  | 'member'
  | 'viewer';

export type WorkspaceType = 'personal' | 'organization';

export type WorkspaceUseCase =
  | 'individual'
  | 'developer'
  | 'designer'
  | 'creator'
  | 'manager'
  | 'freelancer'
  | 'business'
  | 'enterprise';

export interface UserProfile {
  id: string;
  email: string;
  displayName: string;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  workspaceType: WorkspaceType;
  useCase: WorkspaceUseCase;
  ownerUserId: string;
  createdAt: string;
  role: WorkspaceRole;
  memberCount: number;
  credentialCount: number;
}

export interface WorkspaceMember {
  id: string;
  userId: string;
  role: WorkspaceRole;
  status: 'active' | 'revoked';
  createdAt: string;
  email: string;
  displayName: string;
}

export interface WorkspaceInvitation {
  id: string;
  workspaceId: string;
  invitedEmail: string;
  role: WorkspaceRole;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  expiresAt: string;
  createdAt: string;
  invitedByName?: string;
}

export interface VaultCredentialMeta {
  id: string;
  workspaceId: string;
  ownerUserId: string;
  ownerName: string;
  scope: 'personal' | 'shared_workspace' | 'org_managed';
  provider: string;
  label: string;
  credentialType: 'ai_api_key' | 'app_api_key' | 'oauth_token' | 'mcp_token';
  maskedHint: string;
  keyVersion: number;
  status: 'active' | 'revoked';
  createdAt: string;
  rotatedAt: string | null;
  revokedAt: string | null;
}

export interface AuditLogEntry {
  id: string;
  workspaceId: string;
  actorUserId: string | null;
  actorEmail: string | null;
  actorName: string | null;
  correlationId: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  outcome: 'success' | 'denied' | 'failure';
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface SessionInfo {
  id: string;
  activeWorkspaceId: string | null;
  userAgent: string;
  ipAddress: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  lastSeenAt: string;
  isCurrent: boolean;
}

export interface RoleDefinition {
  role: WorkspaceRole;
  label: string;
  permissions: string[];
  invitable: boolean;
}

export type ModelProviderId = 'gemini' | 'openai' | 'anthropic' | 'custom_openai';

export interface ModelCatalogueItem {
  provider: ModelProviderId;
  label: string;
  models: string[];
  requiresUserKey: boolean;
  notes: string;
}

export interface ModelConfigItem {
  id: string;
  workspaceId: string;
  provider: ModelProviderId;
  modelId: string;
  displayName: string;
  credentialId: string | null;
  credentialLabel?: string | null;
  credentialHint?: string | null;
  endpointUrl: string | null;
  systemInstruction: string;
  isDefault: boolean;
  status: 'active' | 'disabled';
  createdAt: string;
  updatedAt: string;
}

export type SupportTier =
  | 'official'
  | 'oauth_configurable'
  | 'community'
  | 'experimental'
  | 'unavailable';

export type RiskLevel = 'read_only' | 'consequential';

export interface MarketplaceItem {
  connectorKey: string;
  name: string;
  category: string;
  supportTier: SupportTier;
  publisher: string;
  version: string;
  verificationStatus: string;
  requiredSubscription: string;
  permissionsSummary: string;
  knownLimitations: string;
  lastReviewedAt: string;
  supportContact: string;
  killSwitchDisabled?: boolean;
  authMode: 'workspace_builtin' | 'vault_token' | 'oauth' | 'none';
  description: string;
  tools: Array<{ name: string; description: string; riskLevel: RiskLevel }>;
  connectionStatus: 'connected' | 'disconnected' | 'error';
  credentialId: string | null;
  credentialHint: string | null;
  updatedAt: string | null;
}

export interface WorkspaceDoc {
  id: string;
  workspaceId: string;
  title: string;
  content: string;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ToolDescriptor {
  name: string;
  connectorKey: string;
  description: string;
  riskLevel: RiskLevel;
  enabled: boolean;
  requireApproval: boolean;
  inputSchema: Record<string, unknown>;
  isCustom?: boolean;
}

export interface ToolApprovalItem {
  id: string;
  workspaceId: string;
  requestedByUserId: string;
  requestedByName: string;
  toolName: string;
  input: Record<string, unknown>;
  riskLevel: RiskLevel;
  status: 'pending' | 'approved' | 'rejected' | 'executed';
  decidedByUserId: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface ToolExecutionItem {
  id: string;
  workspaceId: string;
  actorUserId: string | null;
  actorName: string | null;
  correlationId: string;
  source: string;
  toolName: string;
  riskLevel: RiskLevel;
  approvalId: string | null;
  status: 'succeeded' | 'failed' | 'denied' | 'pending_approval';
  durationMs: number;
  outputPreview: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface CustomToolItem {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  httpMethod: string;
  endpointUrl: string;
  credentialId: string | null;
  credentialHint: string | null;
  inputSchemaJson: string;
  riskLevel: RiskLevel;
  createdAt: string;
}

export interface WorkflowStep {
  id: string;
  type: 'tool' | 'model';
  label: string;
  toolName?: string;
  input?: Record<string, unknown>;
  prompt?: string;
}

export interface WorkflowDefinitionItem {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  steps: WorkflowStep[];
  status: 'active' | 'paused';
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowRunItem {
  id: string;
  workspaceId: string;
  workflowId: string;
  workflowName: string;
  idempotencyKey: string | null;
  status: 'completed' | 'awaiting_approval' | 'failed';
  stepResults: Array<Record<string, unknown>>;
  createdAt: string;
  completedAt: string | null;
}

export interface McpSessionItem {
  id: string;
  workspaceId: string;
  userId: string;
  userName: string;
  clientName: string;
  status: 'active' | 'closed' | 'revoked';
  createdAt: string;
  lastActivityAt: string;
}

export interface McpBridgeItem {
  id: string;
  workspaceId: string;
  name: string;
  endpointUrl: string;
  credentialId: string | null;
  discoveredTools: Array<{ name: string; description: string }>;
  status: 'active' | 'disabled' | 'error';
  lastCheckedAt: string | null;
  createdAt: string;
}

export interface PlanCommercialTerms {
  currency: 'USD';
  annualPricing: string;
  taxesPolicy: string;
  workspacesLimit: string;
  aiProvidersPolicy: string;
  supportLevel: string;
  teamFeatures: string;
  enterpriseFeatures: string;
  overagePolicy: string;
  cancellationPolicy: string;
}

export interface PlanRecord {
  id: string;
  code: 'free' | 'plus' | 'team' | 'enterprise';
  name: string;
  audience: string;
  plan_type: 'individual' | 'team';
  monthly_price_cents: number;
  included_seats: number;
  max_tool_executions_monthly: number;
  max_connected_apps: number;
  max_mcp_sessions: number;
  max_storage_mb: number;
  commercialTerms?: PlanCommercialTerms | null;
}

export interface BillingSummaryPayload {
  plans: PlanRecord[];
  liveBillingEnabled?: boolean;
  subscription: {
    id: string;
    workspaceId: string;
    planCode: 'free' | 'plus' | 'team' | 'enterprise';
    providerSubscriptionId: string;
    status: string;
    purchasedSeats: number;
    currentPeriodStart: string;
    currentPeriodEnd: string;
    graceUntil: string | null;
    planName: string;
    monthlyPriceCents: number;
    maxToolExecutionsMonthly: number;
    maxConnectedApps: number;
    maxMcpSessions: number;
    maxStorageMb: number;
  } | null;
  billingAccount: {
    id: string;
    billingEmail: string;
    providerCustomerId: string;
  } | null;
  seats: Array<{
    id: string;
    userId: string;
    email: string;
    displayName: string;
    allocatedAt: string;
  }>;
  invoices: Array<{
    id: string;
    planCode: string;
    amountCents: number;
    currency: string;
    status: string;
    idempotencyKey: string | null;
    createdAt: string;
  }>;
  usage: Array<{ eventType: string; units: number }>;
}

export interface ApiKeyItem {
  id: string;
  workspaceId: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  status: 'active' | 'revoked';
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  revokedAt: string | null;
}

export interface MonitorSnapshotPayload {
  processTelemetry: {
    totalApiRequests: number;
    serverErrors5xx: number;
    authDenials401_403: number;
    rateLimitEvents429: number;
    latencyMs: {
      sampleSize: number;
      p50: number;
      p95: number;
      p99: number;
    };
    uptimeSeconds: number;
    memoryMb: number;
  };
  providerHealth: Array<{
    provider: ModelProviderId;
    circuit: 'closed' | 'open' | 'half_open';
    consecutiveFailures: number;
    lastError: string | null;
    totalCalls: number;
    totalFailures: number;
  }>;
  workspaceMetrics: {
    toolExecutions: {
      total: number;
      succeeded: number;
      failed: number;
      pendingApproval: number;
      avgDurationMs: number;
    };
    activeMcpSessions: number;
    usageByType: Array<{ eventType: string; units: number }>;
  };
}

export interface WorkspacePolicy {
  workspaceId: string;
  requireApprovalForWrites: boolean;
  allowCustomEgress: boolean;
  retentionDays: number;
  updatedAt: string;
}

export interface ServiceStatusPayload {
  overallStatus: 'alpha_operational' | 'partial_degradation' | 'major_outage';
  releaseStage: string;
  checkedAt: string;
  components: Array<{
    id: string;
    name: string;
    status: 'operational' | 'degraded' | 'sandbox_only' | 'disabled' | 'outage';
    detail: string;
  }>;
  incidents: Array<{ id: string; title: string; status: string; startedAt: string }>;
}

export interface FeatureFlagItem {
  flagKey: string;
  enabled: boolean;
  rolloutPercent: number;
  activeForWorkspace: boolean;
  description: string;
  updatedAt: string;
}

export interface SupportFeedbackItem {
  id: string;
  workspaceId: string;
  category: 'bug' | 'feature' | 'integration' | 'billing' | 'performance' | 'security' | 'ux';
  subject: string;
  message: string;
  consentToContact: boolean;
  status: 'open' | 'acknowledged';
  createdAt: string;
}

export type NavSection =
  | 'home'
  | 'workspaces'
  | 'models'
  | 'connectors'
  | 'mcp'
  | 'tools'
  | 'workflows'
  | 'vault'
  | 'security'
  | 'audit'
  | 'billing'
  | 'developer'
  | 'admin'
  | 'support'
  | 'account';
