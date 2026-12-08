import crypto from 'node:crypto';
import net from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { hashPassword, validatePasswordStrength, verifyPassword } from './auth-crypto';
import { recordAuditEvent, withTransaction } from './db';
import { setFeatureFlag } from './feature-flags';
import type { McpGatewayManager } from './mcp-gateway';

export class EmergencyActionError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 400, code = 'EMERGENCY_ACTION_ERROR') {
    super(message);
    this.name = 'EmergencyActionError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface OperatorStatusSummary {
  configuredMode: 'env' | 'claimed' | 'unclaimed';
  isPlatformAdmin: boolean;
  isOperatorSession: boolean;
  requiresEmailAllowlist: boolean;
}

const OPERATOR_SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;

export function normalizeClientIp(rawIp: string | undefined): string {
  const trimmed = (rawIp ?? '').trim();
  if (!trimmed) return 'unknown';
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice(7);
  }
  return trimmed;
}

export function isTrafficRestricted(db: DatabaseSync, rawIp: string | undefined): {
  restricted: boolean;
  ruleId?: string;
  reason?: string;
} {
  const ip = normalizeClientIp(rawIp);
  if (!ip || ip === 'unknown') {
    return { restricted: false };
  }
  const nowIso = new Date().toISOString();
  const rules = db
    .prepare(
      `SELECT id, target_type, target_value, reason, expires_at
       FROM traffic_restrictions
       WHERE active = 1`
    )
    .all() as Array<{
    id: string;
    target_type: 'ip' | 'prefix';
    target_value: string;
    reason: string;
    expires_at: string | null;
  }>;

  for (const r of rules) {
    if (r.expires_at && r.expires_at <= nowIso) {
      continue;
    }
    if (r.target_type === 'ip' && ip === r.target_value) {
      return { restricted: true, ruleId: r.id, reason: r.reason };
    }
    if (r.target_type === 'prefix' && ip.startsWith(r.target_value)) {
      return { restricted: true, ruleId: r.id, reason: r.reason };
    }
  }
  return { restricted: false };
}

function getAllowedAdminEmails(): string[] {
  const raw = process.env.ONE_PLATFORM_ADMIN_EMAILS?.trim() ?? '';
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function isEmailAllowedAsOperator(email: string): boolean {
  const allowlist = getAllowedAdminEmails();
  if (allowlist.length === 0) return true;
  return allowlist.includes(email.trim().toLowerCase());
}

export function getOperatorStatus(
  db: DatabaseSync,
  userId: string,
  sessionId: string
): OperatorStatusSummary {
  const envPasscode = process.env.ONE_OPERATOR_PASSCODE?.trim();
  const cfg = db
    .prepare(`SELECT passcode_hash FROM platform_operator_config WHERE id = 'primary'`)
    .get() as { passcode_hash: string | null } | undefined;

  const configuredMode: 'env' | 'claimed' | 'unclaimed' = envPasscode
    ? 'env'
    : cfg?.passcode_hash
    ? 'claimed'
    : 'unclaimed';

  const user = db
    .prepare(`SELECT email, is_platform_admin, status FROM users WHERE id = ?`)
    .get(userId) as { email: string; is_platform_admin: number; status: string } | undefined;

  const session = db
    .prepare(`SELECT operator_verified_at, revoked_at FROM user_sessions WHERE id = ? AND user_id = ?`)
    .get(sessionId, userId) as { operator_verified_at: string | null; revoked_at: string | null } | undefined;

  const verifiedAtMs = session?.operator_verified_at
    ? Date.parse(session.operator_verified_at)
    : Number.NaN;
  const freshSession =
    Boolean(session && !session.revoked_at) &&
    Number.isFinite(verifiedAtMs) &&
    Date.now() - verifiedAtMs < OPERATOR_SESSION_MAX_AGE_MS;

  const isPlatformAdmin =
    Boolean(user && user.status === 'active' && user.is_platform_admin === 1) &&
    isEmailAllowedAsOperator(user?.email ?? '');

  return {
    configuredMode,
    isPlatformAdmin,
    isOperatorSession: isPlatformAdmin && freshSession,
    requiresEmailAllowlist: getAllowedAdminEmails().length > 0,
  };
}

export function bootstrapOperatorAccess(
  db: DatabaseSync,
  params: {
    userId: string;
    email: string;
    sessionId: string;
    authMethod: 'cookie' | 'bearer';
    passcode: string;
    correlationId: string;
  }
): OperatorStatusSummary {
  if (params.authMethod !== 'cookie') {
    throw new EmergencyActionError(
      'Operator claim requires an interactive browser session.',
      403,
      'OPERATOR_COOKIE_SESSION_REQUIRED'
    );
  }
  if (process.env.ONE_OPERATOR_PASSCODE?.trim()) {
    throw new EmergencyActionError(
      'Operator access is managed by environment secret ONE_OPERATOR_PASSCODE.',
      403,
      'OPERATOR_MANAGED_BY_ENV'
    );
  }
  if (!isEmailAllowedAsOperator(params.email)) {
    throw new EmergencyActionError(
      'Your email is not on ONE_PLATFORM_ADMIN_EMAILS.',
      403,
      'OPERATOR_EMAIL_NOT_ALLOWED'
    );
  }

  const strengthErr = validatePasswordStrength(params.passcode);
  if (strengthErr) {
    throw new EmergencyActionError(
      `Operator passcode rejected: ${strengthErr}`,
      400,
      'WEAK_OPERATOR_PASSCODE'
    );
  }

  const now = new Date().toISOString();
  withTransaction(db, () => {
    const existing = db
      .prepare(`SELECT passcode_hash FROM platform_operator_config WHERE id = 'primary'`)
      .get() as { passcode_hash: string | null } | undefined;

    if (existing?.passcode_hash) {
      throw new EmergencyActionError(
        'Platform operator access has already been claimed.',
        409,
        'OPERATOR_ALREADY_CLAIMED'
      );
    }

    const { hash, salt } = hashPassword(params.passcode);
    db.prepare(
      `INSERT INTO platform_operator_config (id, passcode_hash, passcode_salt, claimed_by_user_id, claimed_at, updated_at)
       VALUES ('primary', ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         passcode_hash = excluded.passcode_hash,
         passcode_salt = excluded.passcode_salt,
         claimed_by_user_id = excluded.claimed_by_user_id,
         claimed_at = excluded.claimed_at,
         updated_at = excluded.updated_at`
    ).run(hash, salt, params.userId, now, now);

    db.prepare(`UPDATE users SET is_platform_admin = 1, updated_at = ? WHERE id = ?`).run(
      now,
      params.userId
    );
    db.prepare(`UPDATE user_sessions SET operator_verified_at = ? WHERE id = ? AND user_id = ?`).run(
      now,
      params.sessionId,
      params.userId
    );

    recordAuditEvent(db, {
      workspaceId: null,
      actorUserId: params.userId,
      correlationId: params.correlationId,
      action: 'emergency.operator_bootstrapped',
      resourceType: 'platform_operator',
      resourceId: params.userId,
      outcome: 'success',
      forbiddenSecrets: [params.passcode],
    });
  });

  return getOperatorStatus(db, params.userId, params.sessionId);
}

function timingSafeEnvCompare(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function verifyOperatorAccess(
  db: DatabaseSync,
  params: {
    userId: string;
    email: string;
    sessionId: string;
    authMethod: 'cookie' | 'bearer';
    passcode: string;
    correlationId: string;
  }
): OperatorStatusSummary {
  if (params.authMethod !== 'cookie') {
    throw new EmergencyActionError(
      'Operator authentication requires an interactive session.',
      403,
      'OPERATOR_COOKIE_SESSION_REQUIRED'
    );
  }
  if (!isEmailAllowedAsOperator(params.email)) {
    recordAuditEvent(db, {
      workspaceId: null,
      actorUserId: params.userId,
      correlationId: params.correlationId,
      action: 'security.operator_verify_denied',
      resourceType: 'platform_operator',
      resourceId: params.userId,
      outcome: 'denied',
      metadata: { reason: 'email_not_in_allowlist' },
      forbiddenSecrets: [params.passcode],
    });
    throw new EmergencyActionError(
      'Your account is not authorized as a platform operator.',
      403,
      'OPERATOR_EMAIL_NOT_ALLOWED'
    );
  }

  const envPasscode = process.env.ONE_OPERATOR_PASSCODE?.trim();
  let verified = false;
  if (envPasscode) {
    verified = timingSafeEnvCompare(params.passcode, envPasscode);
  } else {
    const cfg = db
      .prepare(`SELECT passcode_hash, passcode_salt FROM platform_operator_config WHERE id = 'primary'`)
      .get() as { passcode_hash: string | null; passcode_salt: string | null } | undefined;
    if (!cfg?.passcode_hash || !cfg?.passcode_salt) {
      throw new EmergencyActionError(
        'Platform operator access has not been configured yet.',
        409,
        'OPERATOR_UNCLAIMED'
      );
    }
    verified = verifyPassword(params.passcode, cfg.passcode_hash, cfg.passcode_salt);
  }

  if (!verified) {
    recordAuditEvent(db, {
      workspaceId: null,
      actorUserId: params.userId,
      correlationId: params.correlationId,
      action: 'security.operator_verify_denied',
      resourceType: 'platform_operator',
      resourceId: params.userId,
      outcome: 'denied',
      forbiddenSecrets: [params.passcode],
    });
    throw new EmergencyActionError('Invalid operator passcode.', 403, 'INVALID_OPERATOR_PASSCODE');
  }

  const now = new Date().toISOString();
  withTransaction(db, () => {
    db.prepare(`UPDATE users SET is_platform_admin = 1, updated_at = ? WHERE id = ?`).run(
      now,
      params.userId
    );
    db.prepare(`UPDATE user_sessions SET operator_verified_at = ? WHERE id = ? AND user_id = ?`).run(
      now,
      params.sessionId,
      params.userId
    );
    recordAuditEvent(db, {
      workspaceId: null,
      actorUserId: params.userId,
      correlationId: params.correlationId,
      action: 'emergency.operator_verified',
      resourceType: 'platform_operator',
      resourceId: params.userId,
      outcome: 'success',
      forbiddenSecrets: [params.passcode],
    });
  });

  return getOperatorStatus(db, params.userId, params.sessionId);
}

export function assertOperatorAuthorized(
  db: DatabaseSync,
  params: {
    userId: string;
    sessionId: string;
    authMethod: 'cookie' | 'bearer';
    patId?: string;
    correlationId: string;
  }
): void {
  if (params.authMethod !== 'cookie' || params.patId) {
    recordAuditEvent(db, {
      workspaceId: null,
      actorUserId: params.userId,
      correlationId: params.correlationId,
      action: 'security.operator_access_denied',
      resourceType: 'platform_operator',
      resourceId: params.userId,
      outcome: 'denied',
      metadata: { reason: 'non_interactive_token_rejected' },
    });
    throw new EmergencyActionError(
      'Platform emergency controls require an operator-verified interactive session.',
      403,
      'OPERATOR_AUTH_REQUIRED'
    );
  }

  const status = getOperatorStatus(db, params.userId, params.sessionId);
  if (!status.isOperatorSession) {
    recordAuditEvent(db, {
      workspaceId: null,
      actorUserId: params.userId,
      correlationId: params.correlationId,
      action: 'security.operator_access_denied',
      resourceType: 'platform_operator',
      resourceId: params.userId,
      outcome: 'denied',
      metadata: { configuredMode: status.configuredMode },
    });
    throw new EmergencyActionError(
      'Platform operator verification is required to execute platform-wide emergency controls.',
      403,
      'OPERATOR_AUTH_REQUIRED'
    );
  }
}

export function suspendUserAccount(
  db: DatabaseSync,
  mcpGateway: McpGatewayManager,
  params: {
    actorUserId: string;
    targetUserId: string;
    reason: string;
    correlationId: string;
  }
) {
  if (params.actorUserId === params.targetUserId) {
    throw new EmergencyActionError(
      'Operators cannot suspend their own active account.',
      400,
      'CANNOT_SUSPEND_SELF'
    );
  }
  const cleanReason = params.reason.trim().slice(0, 300) || 'Suspended by incident response';
  const target = db
    .prepare(`SELECT id, email, status FROM users WHERE id = ?`)
    .get(params.targetUserId) as { id: string; email: string; status: string } | undefined;

  if (!target) {
    throw new EmergencyActionError('Target user account not found.', 404, 'USER_NOT_FOUND');
  }

  const now = new Date().toISOString();
  let revokedKeys: Array<{ id: string }> = [];
  withTransaction(db, () => {
    db.prepare(
      `UPDATE users SET status = 'suspended', suspended_at = ?, suspended_reason = ?, updated_at = ? WHERE id = ?`
    ).run(now, cleanReason, now, target.id);

    db.prepare(
      `UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`
    ).run(now, target.id);

    revokedKeys = db
      .prepare(`SELECT id FROM api_keys WHERE user_id = ? AND status = 'active'`)
      .all(target.id) as Array<{ id: string }>;

    db.prepare(
      `UPDATE api_keys SET status = 'revoked', revoked_at = ? WHERE user_id = ? AND status = 'active'`
    ).run(now, target.id);

    db.prepare(
      `UPDATE mcp_sessions SET status = 'revoked', last_activity_at = ? WHERE user_id = ? AND status = 'active'`
    ).run(now, target.id);

    recordAuditEvent(db, {
      workspaceId: null,
      actorUserId: params.actorUserId,
      correlationId: params.correlationId,
      action: 'emergency.account_suspended',
      resourceType: 'user',
      resourceId: target.id,
      outcome: 'success',
      metadata: { targetEmail: target.email, reason: cleanReason, revokedPatCount: revokedKeys.length },
    });
  });

  mcpGateway.revokeUserSessions(target.id);
  for (const k of revokedKeys) {
    mcpGateway.revokeWorkspaceTokenSessions(k.id);
  }

  return { suspended: true, userId: target.id, email: target.email, suspendedAt: now };
}

export function restoreUserAccount(
  db: DatabaseSync,
  params: { actorUserId: string; targetUserId: string; correlationId: string }
) {
  const target = db
    .prepare(`SELECT id, email FROM users WHERE id = ?`)
    .get(params.targetUserId) as { id: string; email: string } | undefined;

  if (!target) {
    throw new EmergencyActionError('Target user account not found.', 404, 'USER_NOT_FOUND');
  }
  const now = new Date().toISOString();
  withTransaction(db, () => {
    db.prepare(
      `UPDATE users SET status = 'active', suspended_at = NULL, suspended_reason = NULL, updated_at = ? WHERE id = ?`
    ).run(now, target.id);

    recordAuditEvent(db, {
      workspaceId: null,
      actorUserId: params.actorUserId,
      correlationId: params.correlationId,
      action: 'emergency.account_restored',
      resourceType: 'user',
      resourceId: target.id,
      outcome: 'success',
      metadata: { targetEmail: target.email },
    });
  });

  return { restored: true, userId: target.id };
}

export function emergencyRevokeCredentialOrPat(
  db: DatabaseSync,
  mcpGateway: McpGatewayManager,
  params: {
    actorUserId: string;
    workspaceId?: string;
    credentialId?: string;
    apiKeyId?: string;
    reason: string;
    correlationId: string;
  }
) {
  const cleanReason = params.reason.trim().slice(0, 240) || 'Emergency credential revocation';
  const now = new Date().toISOString();
  let revokedCredCount = 0;
  let revokedPatCount = 0;
  const revokedPatIds: string[] = [];

  withTransaction(db, () => {
    if (params.credentialId) {
      const sql = params.workspaceId
        ? `UPDATE vault_credentials
           SET status = 'revoked', revoked_at = ?, ciphertext = 'REVOKED', wrapped_dek = 'REVOKED',
               iv = 'REVOKED', auth_tag = 'REVOKED', dek_iv = 'REVOKED', dek_auth_tag = 'REVOKED'
           WHERE id = ? AND workspace_id = ? AND status = 'active'`
        : `UPDATE vault_credentials
           SET status = 'revoked', revoked_at = ?, ciphertext = 'REVOKED', wrapped_dek = 'REVOKED',
               iv = 'REVOKED', auth_tag = 'REVOKED', dek_iv = 'REVOKED', dek_auth_tag = 'REVOKED'
           WHERE id = ? AND status = 'active'`;
      const r = params.workspaceId
        ? db.prepare(sql).run(now, params.credentialId, params.workspaceId)
        : db.prepare(sql).run(now, params.credentialId);
      revokedCredCount = Number(r.changes);
    }

    if (params.apiKeyId) {
      const sql = params.workspaceId
        ? `UPDATE api_keys SET status = 'revoked', revoked_at = ? WHERE id = ? AND workspace_id = ? AND status = 'active'`
        : `UPDATE api_keys SET status = 'revoked', revoked_at = ? WHERE id = ? AND status = 'active'`;
      const r = params.workspaceId
        ? db.prepare(sql).run(now, params.apiKeyId, params.workspaceId)
        : db.prepare(sql).run(now, params.apiKeyId);
      revokedPatCount = Number(r.changes);
      if (revokedPatCount > 0) revokedPatIds.push(params.apiKeyId);
    }

    if (!params.credentialId && !params.apiKeyId && params.workspaceId) {
      const activeKeys = db
        .prepare(`SELECT id FROM api_keys WHERE workspace_id = ? AND status = 'active'`)
        .all(params.workspaceId) as Array<{ id: string }>;
      for (const k of activeKeys) revokedPatIds.push(k.id);

      const patRes = db
        .prepare(
          `UPDATE api_keys SET status = 'revoked', revoked_at = ? WHERE workspace_id = ? AND status = 'active'`
        )
        .run(now, params.workspaceId);
      revokedPatCount = Number(patRes.changes);

      const credRes = db
        .prepare(
          `UPDATE vault_credentials
           SET status = 'revoked', revoked_at = ?, ciphertext = 'REVOKED', wrapped_dek = 'REVOKED',
               iv = 'REVOKED', auth_tag = 'REVOKED', dek_iv = 'REVOKED', dek_auth_tag = 'REVOKED'
           WHERE workspace_id = ? AND status = 'active'`
        )
        .run(now, params.workspaceId);
      revokedCredCount = Number(credRes.changes);

      db.prepare(
        `UPDATE mcp_sessions SET status = 'revoked', last_activity_at = ? WHERE workspace_id = ? AND status = 'active'`
      ).run(now, params.workspaceId);
    }

    recordAuditEvent(db, {
      workspaceId: params.workspaceId ?? null,
      actorUserId: params.actorUserId,
      correlationId: params.correlationId,
      action: 'emergency.credentials_revoked',
      resourceType: params.credentialId ? 'vault_credential' : params.apiKeyId ? 'api_key' : 'workspace',
      resourceId: params.credentialId ?? params.apiKeyId ?? params.workspaceId ?? null,
      outcome: 'success',
      metadata: { reason: cleanReason, revokedCredCount, revokedPatCount },
    });
  });

  for (const patId of revokedPatIds) {
    mcpGateway.revokeWorkspaceTokenSessions(patId);
  }
  if (!params.credentialId && !params.apiKeyId && params.workspaceId) {
    const wsUsers = db
      .prepare(`SELECT DISTINCT user_id FROM mcp_sessions WHERE workspace_id = ?`)
      .all(params.workspaceId) as Array<{ user_id: string }>;
    for (const u of wsUsers) {
      mcpGateway.revokeUserSessions(u.user_id);
    }
  }

  return { revokedCredCount, revokedPatCount, revokedAt: now };
}

export function addTrafficRestriction(
  db: DatabaseSync,
  params: {
    actorUserId: string;
    targetType: 'ip' | 'prefix';
    targetValue: string;
    reason: string;
    correlationId: string;
  }
) {
  const value = params.targetValue.trim();
  const reason = params.reason.trim().slice(0, 240) || 'Suspicious traffic restricted';

  if (params.targetType === 'ip') {
    if (net.isIP(value) === 0) {
      throw new EmergencyActionError('Provide a valid IPv4 or IPv6 address.', 400, 'INVALID_IP');
    }
    if (value === '127.0.0.1' || value === '::1') {
      throw new EmergencyActionError(
        'Loopback host address cannot be added to global blocklist.',
        400,
        'LOOPBACK_PROTECTED'
      );
    }
  } else {
    if (value.length < 6 || value.length > 64 || !/^[0-9a-fA-F.:]+$/.test(value)) {
      throw new EmergencyActionError(
        'Prefix must be 6–64 valid IP prefix characters (e.g., 203.0.113.).',
        400,
        'INVALID_PREFIX'
      );
    }
    if (value.startsWith('127.') || value.startsWith('::1')) {
      throw new EmergencyActionError(
        'Loopback prefix cannot be added to global blocklist.',
        400,
        'LOOPBACK_PROTECTED'
      );
    }
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO traffic_restrictions (id, target_type, target_value, reason, active, created_by_user_id, created_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT (target_value) DO UPDATE SET
         target_type = excluded.target_type,
         reason = excluded.reason,
         active = 1,
         released_at = NULL,
         created_by_user_id = excluded.created_by_user_id`
    ).run(id, params.targetType, value, reason, params.actorUserId, now);

    recordAuditEvent(db, {
      workspaceId: null,
      actorUserId: params.actorUserId,
      correlationId: params.correlationId,
      action: 'emergency.traffic_restricted',
      resourceType: 'traffic_restriction',
      resourceId: value,
      outcome: 'success',
      metadata: { targetType: params.targetType, targetValue: value, reason },
    });
  });

  const saved = db
    .prepare(
      `SELECT id, target_type AS targetType, target_value AS targetValue, reason, active, created_at AS createdAt
       FROM traffic_restrictions WHERE target_value = ?`
    )
    .get(value);

  return saved;
}

export function releaseTrafficRestriction(
  db: DatabaseSync,
  params: { actorUserId: string; ruleId: string; correlationId: string }
) {
  const now = new Date().toISOString();
  const res = db
    .prepare(`UPDATE traffic_restrictions SET active = 0, released_at = ? WHERE id = ? AND active = 1`)
    .run(now, params.ruleId);
  if (res.changes === 0) {
    throw new EmergencyActionError('Active traffic restriction not found.', 404, 'RULE_NOT_FOUND');
  }
  recordAuditEvent(db, {
    workspaceId: null,
    actorUserId: params.actorUserId,
    correlationId: params.correlationId,
    action: 'emergency.traffic_released',
    resourceType: 'traffic_restriction',
    resourceId: params.ruleId,
    outcome: 'success',
  });
  return { released: true, ruleId: params.ruleId };
}

export function togglePlatformKillSwitch(
  db: DatabaseSync,
  params: {
    actorUserId: string;
    flagKey: string;
    enabled: boolean;
    reason: string;
    correlationId: string;
  }
) {
  const allowedPattern = /^(feature|connector)\.[a-z0-9_]+\.enabled$/;
  if (!allowedPattern.test(params.flagKey)) {
    throw new EmergencyActionError('Invalid platform kill-switch flag key.', 400, 'INVALID_FLAG_KEY');
  }
  setFeatureFlag(db, params.flagKey, {
    enabled: params.enabled,
    rolloutPercent: params.enabled ? 100 : 0,
  });
  recordAuditEvent(db, {
    workspaceId: null,
    actorUserId: params.actorUserId,
    correlationId: params.correlationId,
    action: 'emergency.platform_flag_toggled',
    resourceType: 'feature_flag',
    resourceId: params.flagKey,
    outcome: 'success',
    metadata: { enabled: params.enabled, reason: params.reason.slice(0, 200) },
  });
  return { flagKey: params.flagKey, enabled: params.enabled, updatedAt: new Date().toISOString() };
}
