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

export type Permission =
  | 'workspace:read'
  | 'workspace:update'
  | 'workspace:delete'
  | 'members:read'
  | 'members:invite'
  | 'members:manage'
  | 'vault:read_meta'
  | 'vault:write_personal'
  | 'vault:write_shared'
  | 'vault:rotate'
  | 'vault:revoke'
  | 'models:read'
  | 'models:write'
  | 'models:run'
  | 'integrations:read'
  | 'integrations:manage'
  | 'tools:execute'
  | 'tools:approve'
  | 'workflows:read'
  | 'workflows:manage'
  | 'mcp:manage'
  | 'api_keys:manage'
  | 'audit:read'
  | 'monitor:read'
  | 'billing:read'
  | 'billing:manage'
  | 'org:admin'
  | 'security:sessions';

export const ROLE_LABELS: Record<WorkspaceRole, string> = {
  personal_owner: 'Personal Owner',
  workspace_owner: 'Workspace Owner',
  org_admin: 'Organization Admin',
  billing_admin: 'Billing Admin',
  developer: 'Developer',
  member: 'Member',
  viewer: 'Read-only Viewer',
};

export const ROLE_RANK: Record<WorkspaceRole, number> = {
  personal_owner: 100,
  workspace_owner: 100,
  org_admin: 80,
  billing_admin: 60,
  developer: 50,
  member: 30,
  viewer: 10,
};

export const ROLE_PERMISSIONS: Record<WorkspaceRole, ReadonlyArray<Permission>> = {
  personal_owner: [
    'workspace:read',
    'workspace:update',
    'workspace:delete',
    'members:read',
    'vault:read_meta',
    'vault:write_personal',
    'vault:rotate',
    'vault:revoke',
    'models:read',
    'models:write',
    'models:run',
    'integrations:read',
    'integrations:manage',
    'tools:execute',
    'tools:approve',
    'workflows:read',
    'workflows:manage',
    'mcp:manage',
    'api_keys:manage',
    'audit:read',
    'monitor:read',
    'billing:read',
    'billing:manage',
    'security:sessions',
  ],
  workspace_owner: [
    'workspace:read',
    'workspace:update',
    'workspace:delete',
    'members:read',
    'members:invite',
    'members:manage',
    'vault:read_meta',
    'vault:write_personal',
    'vault:write_shared',
    'vault:rotate',
    'vault:revoke',
    'models:read',
    'models:write',
    'models:run',
    'integrations:read',
    'integrations:manage',
    'tools:execute',
    'tools:approve',
    'workflows:read',
    'workflows:manage',
    'mcp:manage',
    'api_keys:manage',
    'audit:read',
    'monitor:read',
    'billing:read',
    'billing:manage',
    'org:admin',
    'security:sessions',
  ],
  org_admin: [
    'workspace:read',
    'workspace:update',
    'members:read',
    'members:invite',
    'members:manage',
    'vault:read_meta',
    'vault:write_personal',
    'vault:write_shared',
    'vault:rotate',
    'vault:revoke',
    'models:read',
    'models:write',
    'models:run',
    'integrations:read',
    'integrations:manage',
    'tools:execute',
    'tools:approve',
    'workflows:read',
    'workflows:manage',
    'mcp:manage',
    'api_keys:manage',
    'audit:read',
    'monitor:read',
    'billing:read',
    'org:admin',
    'security:sessions',
  ],
  billing_admin: [
    'workspace:read',
    'members:read',
    'vault:read_meta',
    'vault:write_personal',
    'models:read',
    'integrations:read',
    'workflows:read',
    'audit:read',
    'billing:read',
    'billing:manage',
    'security:sessions',
  ],
  developer: [
    'workspace:read',
    'members:read',
    'vault:read_meta',
    'vault:write_personal',
    'vault:write_shared',
    'vault:rotate',
    'models:read',
    'models:write',
    'models:run',
    'integrations:read',
    'integrations:manage',
    'tools:execute',
    'tools:approve',
    'workflows:read',
    'workflows:manage',
    'mcp:manage',
    'api_keys:manage',
    'audit:read',
    'monitor:read',
    'billing:read',
    'security:sessions',
  ],
  member: [
    'workspace:read',
    'members:read',
    'vault:read_meta',
    'vault:write_personal',
    'models:read',
    'models:run',
    'integrations:read',
    'tools:execute',
    'workflows:read',
    'billing:read',
    'security:sessions',
  ],
  viewer: [
    'workspace:read',
    'members:read',
    'vault:read_meta',
    'models:read',
    'integrations:read',
    'workflows:read',
    'billing:read',
    'security:sessions',
  ],
};

export const INVITABLE_ROLES: ReadonlyArray<WorkspaceRole> = [
  'org_admin',
  'billing_admin',
  'developer',
  'member',
  'viewer',
];

export const VALID_USE_CASES: ReadonlyArray<WorkspaceUseCase> = [
  'individual',
  'developer',
  'designer',
  'creator',
  'manager',
  'freelancer',
  'business',
  'enterprise',
];

export function hasPermission(role: WorkspaceRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export function canAssignRole(actorRole: WorkspaceRole, targetRole: WorkspaceRole): boolean {
  if (!hasPermission(actorRole, 'members:manage')) {
    return false;
  }
  if (!INVITABLE_ROLES.includes(targetRole)) {
    return false;
  }
  if (actorRole === 'workspace_owner') {
    return true;
  }
  return ROLE_RANK[actorRole] > ROLE_RANK[targetRole];
}

export function canManageMember(
  actorRole: WorkspaceRole,
  targetCurrentRole: WorkspaceRole
): boolean {
  if (!hasPermission(actorRole, 'members:manage')) {
    return false;
  }
  if (targetCurrentRole === 'workspace_owner' || targetCurrentRole === 'personal_owner') {
    return false;
  }
  if (actorRole === 'workspace_owner') {
    return true;
  }
  return ROLE_RANK[actorRole] > ROLE_RANK[targetCurrentRole];
}
