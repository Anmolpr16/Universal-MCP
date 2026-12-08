import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import {
  generateOpaqueToken,
  hashPassword,
  hashToken,
  validateEmail,
  validatePasswordStrength,
  verifyPassword,
} from './auth-crypto';
import { BillingError } from './billing';
import {
  ensureWorkspaceDefaults,
  recordAuditEvent,
  resolveTenantContext,
  TenantAccessError,
  withTransaction,
} from './db';
import { EgressBlockedError } from './egress-guard';
import { FeatureDisabledError, isFeatureEnabled } from './feature-flags';
import { McpGatewayManager } from './mcp-gateway';
import { getAllProviderHealth } from './models';
import {
  canAssignRole,
  canManageMember,
  hasPermission,
  INVITABLE_ROLES,
  type Permission,
  ROLE_LABELS,
  ROLE_PERMISSIONS,
  VALID_USE_CASES,
  type WorkspaceRole,
  type WorkspaceUseCase,
} from './rbac';
import { registerPlatformRoutes } from './routes-platform';
import { registerEmergencyRoutes } from './routes-emergency';
import { recordHttpMetric } from './telemetry';
import { encryptSecret } from './vault';
import { isTrafficRestricted, EmergencyActionError } from './emergency';


const SESSION_COOKIE_NAME = 'one_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface AuthenticatedRequest extends Request {
  authUser?: {
    id: string;
    email: string;
    displayName: string;
    sessionId: string;
    activeWorkspaceId: string | null;
    authMethod: 'cookie' | 'bearer';
    patWorkspaceId?: string;
    patScopes?: string[];
    patId?: string;
  };
  correlationId?: string;
  rawBody?: string;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

function createRateLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, RateBucket>();
  return (key: string): boolean => {
    const now = Date.now();
    if (buckets.size > 5000) {
      for (const [k, b] of buckets.entries()) {
        if (b.resetAt <= now) {
          buckets.delete(k);
        }
      }
    }
    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    if (existing.count >= maxRequests) {
      return false;
    }
    existing.count += 1;
    return true;
  };
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function setSessionCookie(req: Request, res: Response, rawToken: string): void {
  const proto = req.headers['x-forwarded-proto'];
  const isHttps = req.secure || proto === 'https';
  const host = (req.headers['x-forwarded-host'] as string | undefined) ?? req.headers.host ?? '';
  const isLocalhost =
    host.startsWith('localhost') || host.startsWith('127.0.0.1') || req.hostname === 'localhost';

  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];

  if (isHttps || isLocalhost) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const proto = req.headers['x-forwarded-proto'];
  const isHttps = req.secure || proto === 'https';
  const host = (req.headers['x-forwarded-host'] as string | undefined) ?? req.headers.host ?? '';
  const isLocalhost =
    host.startsWith('localhost') || host.startsWith('127.0.0.1') || req.hostname === 'localhost';

  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (isHttps || isLocalhost) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${base || 'workspace'}-${crypto.randomBytes(2).toString('hex')}`;
}

export function createApp(db: DatabaseSync) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(
    express.json({
      limit: '256kb',
      verify: (req, _res, buf) => {
        (req as AuthenticatedRequest).rawBody = buf.toString('utf8');
      },
    })
  );

  const authRateLimit = createRateLimiter(30, 60_000);
  const apiRateLimit = createRateLimiter(360, 60_000);
  const mcpGateway = new McpGatewayManager(db);

  // Correlation ID, security headers, and HTTP telemetry
  app.use((req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const cid = crypto.randomUUID();
    const startedAt = Date.now();
    req.correlationId = cid;
    res.setHeader('X-Correlation-Id', cid);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (
      process.env.NODE_ENV === 'production' &&
      (req.secure || req.headers['x-forwarded-proto'] === 'https')
    ) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (req.path.startsWith('/api/')) {
      res.on('finish', () => {
        recordHttpMetric(res.statusCode, Date.now() - startedAt);
      });
    }
    next();
  });

  // Rate limiting on API routes & traffic restrictions
  app.use('/api/', (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const traffic = isTrafficRestricted(db, req.ip);
    if (traffic.restricted) {
      res.status(403).json({
        error: `Access restricted by security policy: ${traffic.reason}`,
        code: 'TRAFFIC_RESTRICTED',
      });
      return;
    }

    if (
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase()) &&
      !req.path.startsWith('/v1/operator/') &&
      isFeatureEnabled(db, 'feature.maintenance_mode.enabled')
    ) {
      res.status(503).json({
        error: 'Platform is currently in emergency maintenance mode. Write operations are paused.',
        code: 'MAINTENANCE_MODE_ACTIVE',
      });
      return;
    }

    const ip = req.ip || 'unknown';
    const isAuthEndpoint = req.path.startsWith('/v1/auth/');
    const allowed = isAuthEndpoint ? authRateLimit(ip) : apiRateLimit(ip);
    if (!allowed) {
      res.status(429).json({
        error: 'Too many requests. Please wait a moment and try again.',
        code: 'RATE_LIMITED',
      });
      return;
    }
    next();
  });

  function authenticatePatToken(rawToken: string) {
    const tokenHash = crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
    const nowIso = new Date().toISOString();
    const keyRow = db
      .prepare(
        `SELECT ak.id, ak.workspace_id, ak.user_id, ak.name, ak.scopes_json, ak.status, ak.expires_at,
                u.email, u.display_name, u.status AS user_status
         FROM api_keys ak
         JOIN users u ON u.id = ak.user_id
         WHERE ak.token_hash = ?`
      )
      .get(tokenHash) as
      | {
          id: string;
          workspace_id: string;
          user_id: string;
          name: string;
          scopes_json: string;
          status: string;
          expires_at: string | null;
          email: string;
          display_name: string;
          user_status: string;
        }
      | undefined;

    if (!keyRow || keyRow.status !== 'active' || keyRow.user_status !== 'active') return null;
    if (keyRow.expires_at && keyRow.expires_at <= nowIso) return null;

    const member = db
      .prepare(
        `SELECT status FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND status = 'active'`
      )
      .get(keyRow.workspace_id, keyRow.user_id);
    if (!member) return null;

    db.prepare(`UPDATE api_keys SET last_used_at = ? WHERE id = ?`).run(nowIso, keyRow.id);
    let scopes: string[] = [];
    try {
      scopes = JSON.parse(keyRow.scopes_json) as string[];
    } catch {
      scopes = [];
    }
    return { ...keyRow, scopes };
  }

  // Authenticate session from HttpOnly cookie OR Bearer token (session token or one_pat_*)
  const requireAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    let rawToken: string | null = null;
    let authMethod: 'cookie' | 'bearer' = 'cookie';

    if (authHeader && authHeader.startsWith('Bearer ')) {
      rawToken = authHeader.slice(7).trim();
      authMethod = 'bearer';
    } else {
      const cookies = parseCookies(req.headers.cookie);
      if (cookies[SESSION_COOKIE_NAME]) {
        rawToken = cookies[SESSION_COOKIE_NAME];
        authMethod = 'cookie';
      }
    }

    if (!rawToken) {
      res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
      return;
    }

    // CSRF protection for cookie-authenticated mutations
    if (
      authMethod === 'cookie' &&
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())
    ) {
      const requestedWith = req.headers['x-requested-with'];
      const origin = req.headers.origin;
      const expectedHost =
        (req.headers['x-forwarded-host'] as string | undefined) ?? req.headers.host;

      if (requestedWith !== 'MARCO-POLIT-Web') {
        res.status(403).json({ error: 'Missing required CSRF header', code: 'CSRF_REJECTED' });
        return;
      }
      if (origin && expectedHost) {
        try {
          const originHost = new URL(origin).host;
          if (originHost !== expectedHost) {
            res.status(403).json({ error: 'Origin mismatch', code: 'CSRF_ORIGIN_MISMATCH' });
            return;
          }
        } catch {
          res.status(403).json({ error: 'Invalid origin', code: 'CSRF_INVALID_ORIGIN' });
          return;
        }
      }
    }

    if (authMethod === 'bearer' && rawToken.startsWith('one_pat_')) {
      const pat = authenticatePatToken(rawToken);
      if (!pat) {
        res.status(401).json({ error: 'Personal access token is invalid or revoked.', code: 'PAT_INVALID' });
        return;
      }
      req.authUser = {
        id: pat.user_id,
        email: pat.email,
        displayName: pat.display_name,
        sessionId: pat.id,
        activeWorkspaceId: pat.workspace_id,
        authMethod: 'bearer',
        patWorkspaceId: pat.workspace_id,
        patScopes: pat.scopes,
        patId: pat.id,
      };
      next();
      return;
    }

    const tokenHash = hashToken(rawToken);
    const nowIso = new Date().toISOString();
    const sessionRow = db
      .prepare(
        `SELECT s.id AS session_id, s.user_id, s.active_workspace_id, s.expires_at, s.revoked_at,
                u.email, u.display_name, u.status AS user_status
         FROM user_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`
      )
      .get(tokenHash) as
      | {
          session_id: string;
          user_id: string;
          active_workspace_id: string | null;
          expires_at: string;
          revoked_at: string | null;
          email: string;
          display_name: string;
          user_status: string;
        }
      | undefined;

    if (!sessionRow || sessionRow.revoked_at || sessionRow.expires_at <= nowIso) {
      res.status(401).json({ error: 'Session is invalid or expired', code: 'SESSION_INVALID' });
      return;
    }

    if (sessionRow.user_status === 'suspended') {
      res.status(403).json({
        error: 'Account has been suspended by incident response administrators.',
        code: 'ACCOUNT_SUSPENDED',
      });
      return;
    }

    db.prepare(`UPDATE user_sessions SET last_seen_at = ? WHERE id = ?`).run(
      nowIso,
      sessionRow.session_id
    );

    req.authUser = {
      id: sessionRow.user_id,
      email: sessionRow.email,
      displayName: sessionRow.display_name,
      sessionId: sessionRow.session_id,
      activeWorkspaceId: sessionRow.active_workspace_id,
      authMethod,
    };
    next();
  };

  function enforceWorkspaceTenant(
    req: AuthenticatedRequest,
    workspaceId: string,
    requiredPermission?: Permission
  ) {
    const authUser = req.authUser!;
    if (authUser.patWorkspaceId && authUser.patWorkspaceId !== workspaceId) {
      recordAuditEvent(db, {
        workspaceId: authUser.patWorkspaceId,
        actorUserId: authUser.id,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'security.pat_cross_tenant_denied',
        resourceType: 'workspace',
        resourceId: workspaceId,
        outcome: 'denied',
      });
      throw new TenantAccessError(
        'Personal Access Token is scoped to a different workspace.',
        403,
        'PAT_WORKSPACE_MISMATCH'
      );
    }
    return resolveTenantContext(db, {
      userId: authUser.id,
      workspaceId,
      requiredPermission,
      correlationId: req.correlationId ?? crypto.randomUUID(),
    });
  }

  function getUserWorkspaces(userId: string) {
    return db
      .prepare(
        `SELECT w.id, w.name, w.slug, w.workspace_type AS workspaceType, w.use_case AS useCase,
                w.owner_user_id AS ownerUserId, w.created_at AS createdAt,
                wm.role,
                (SELECT COUNT(*) FROM workspace_members m WHERE m.workspace_id = w.id AND m.status = 'active') AS memberCount,
                (SELECT COUNT(*) FROM vault_credentials vc
                 WHERE vc.workspace_id = w.id AND vc.status = 'active'
                   AND (vc.scope IN ('shared_workspace', 'org_managed') OR vc.owner_user_id = ?)) AS credentialCount
         FROM workspace_members wm
         JOIN workspaces w ON w.id = wm.workspace_id
         WHERE wm.user_id = ? AND wm.status = 'active'
         ORDER BY CASE WHEN w.workspace_type = 'personal' THEN 0 ELSE 1 END, w.created_at ASC`
      )
      .all(userId, userId) as Array<{
      id: string;
      name: string;
      slug: string;
      workspaceType: 'personal' | 'organization';
      useCase: WorkspaceUseCase;
      ownerUserId: string;
      createdAt: string;
      role: WorkspaceRole;
      memberCount: number;
      credentialCount: number;
    }>;
  }

  function resolveActiveWorkspace(userId: string, preferredId: string | null) {
    const list = getUserWorkspaces(userId);
    if (list.length === 0) return null;
    if (preferredId) {
      const match = list.find((w) => w.id === preferredId);
      if (match) return match;
    }
    return list[0];
  }

  // Health endpoint (non-sensitive)
  app.get('/api/v1/health', (_req, res) => {
    res.json({
      status: 'ok',
      phase: 'alpha-control-plane',
      timestamp: new Date().toISOString(),
    });
  });

  // Truthful public service status endpoint (probes live subsystems without secrets)
  app.get('/api/v1/status', (_req, res) => {
    let dbHealthy = false;
    try {
      const row = db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
      dbHealthy = row?.ok === 1;
    } catch {
      dbHealthy = false;
    }

    const providerHealth = getAllProviderHealth();
    const openCircuits = providerHealth.filter((p) => p.circuit === 'open').map((p) => p.provider);
    const mcpEnabled = isFeatureEnabled(db, 'feature.mcp_gateway.enabled');
    const workflowsEnabled = isFeatureEnabled(db, 'feature.workflows.enabled');
    const liveBillingEnabled = isFeatureEnabled(db, 'feature.live_billing.enabled');
    const hasVaultKey = Boolean(process.env.ONE_VAULT_MASTER_KEY?.trim());
    const vaultKeyStatus = hasVaultKey
      ? 'operational'
      : process.env.NODE_ENV === 'production'
      ? 'outage'
      : 'ephemeral_dev_key';

    const components = [
      {
        id: 'web_app',
        name: 'Main Web Application',
        status: 'operational',
        detail: 'SPA and Express server responding on active process.',
      },
      {
        id: 'authentication',
        name: 'Authentication & Sessions',
        status: dbHealthy ? 'operational' : 'outage',
        detail: dbHealthy
          ? 'Session signing active (email verification & MFA pending before GA).'
          : 'Database probe failed.',
      },
      {
        id: 'api',
        name: 'Control Plane API',
        status: dbHealthy ? 'operational' : 'outage',
        detail: 'REST API active on single-node runtime.',
      },
      {
        id: 'mcp_gateway',
        name: 'MCP Gateway',
        status: !mcpEnabled ? 'disabled' : dbHealthy ? 'operational' : 'outage',
        detail: mcpEnabled
          ? 'Streamable HTTP MCP server active (single-node in-memory transport map).'
          : 'Disabled by platform feature flag.',
      },
      {
        id: 'integrations',
        name: 'Connected Integrations & AI Models',
        status: openCircuits.length > 0 ? 'degraded' : 'operational',
        detail:
          openCircuits.length > 0
            ? `Circuit breaker open for: ${openCircuits.join(', ')}.`
            : 'All configured AI provider circuit breakers closed.',
      },
      {
        id: 'background_workers',
        name: 'Background Processing',
        status: workflowsEnabled ? 'degraded' : 'disabled',
        detail: workflowsEnabled
          ? 'Running synchronously in-process only; external Redis/queue workers not yet deployed.'
          : 'Workflows paused by platform kill switch.',
      },
      {
        id: 'billing',
        name: 'Billing & Payments',
        status: liveBillingEnabled ? 'operational' : 'sandbox_only',
        detail: liveBillingEnabled
          ? 'Live commercial payment processor active.'
          : 'Sandbox ledger & HMAC webhook simulator only; live customer payments disabled pre-GA.',
      },
      {
        id: 'storage',
        name: 'File Storage & Database',
        status: !dbHealthy ? 'outage' : vaultKeyStatus === 'outage' ? 'outage' : 'degraded',
        detail: dbHealthy
          ? `Local SQLite WAL storage active (${hasVaultKey ? 'configured Vault KEK' : 'ephemeral dev Vault key'}); managed PostgreSQL + S3/GCS required for GA.`
          : 'SQLite storage probe failed.',
      },
    ];

    const hasOutage = components.some((c) => c.status === 'outage');
    const overallStatus = hasOutage
      ? 'major_outage'
      : openCircuits.length > 0
      ? 'partial_degradation'
      : 'alpha_operational';

    res.json({
      overallStatus,
      releaseStage: 'Stage 1 (Internal Alpha — Pre-GA)',
      checkedAt: new Date().toISOString(),
      components,
      incidents: [],
    });
  });

  // RBAC role metadata catalogue
  app.get('/api/v1/rbac/roles', requireAuth, (_req, res) => {
    const roles = (Object.keys(ROLE_PERMISSIONS) as WorkspaceRole[]).map((role) => ({
      role,
      label: ROLE_LABELS[role],
      permissions: ROLE_PERMISSIONS[role],
      invitable: INVITABLE_ROLES.includes(role),
    }));
    res.json({ roles });
  });

  // Register account + auto-create Personal Workspace
  app.post('/api/v1/auth/register', (req: AuthenticatedRequest, res: Response) => {
    const email = validateEmail(req.body?.email);
    const displayName =
      typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const useCase: WorkspaceUseCase = VALID_USE_CASES.includes(req.body?.useCase)
      ? req.body.useCase
      : 'individual';
    const confirmAdultAge = req.body?.confirmAdultAge === true;

    if (!confirmAdultAge) {
      res.status(400).json({
        error: 'Account registration requires confirming you are at least 18 years old.',
        code: 'AGE_CONFIRMATION_REQUIRED',
      });
      return;
    }

    if (!email) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    if (displayName.length < 2 || displayName.length > 80) {
      res.status(400).json({ error: 'Display name must be between 2 and 80 characters.' });
      return;
    }
    const pwdErr = validatePasswordStrength(password);
    if (pwdErr) {
      res.status(400).json({ error: pwdErr });
      return;
    }

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const userId = crypto.randomUUID();
    const workspaceId = crypto.randomUUID();
    const memberId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    const { hash: passwordHash, salt: passwordSalt } = hashPassword(password);
    const { raw: rawSessionToken, hash: sessionTokenHash } = generateOpaqueToken();

    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO users (id, email, display_name, password_hash, password_salt, age_confirmed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(userId, email, displayName, passwordHash, passwordSalt, now, now, now);

      const personalName = `${displayName.split(' ')[0]}'s Personal Workspace`;
      db.prepare(
        `INSERT INTO workspaces (id, name, slug, workspace_type, use_case, owner_user_id, created_at, updated_at)
         VALUES (?, ?, ?, 'personal', ?, ?, ?, ?)`
      ).run(workspaceId, personalName, slugify(personalName), useCase, userId, now, now);

      db.prepare(
        `INSERT INTO workspace_members (id, workspace_id, user_id, role, status, created_at, updated_at)
         VALUES (?, ?, ?, 'personal_owner', 'active', ?, ?)`
      ).run(memberId, workspaceId, userId, now, now);

      ensureWorkspaceDefaults(db, {
        workspaceId,
        ownerUserId: userId,
        ownerEmail: email,
        workspaceType: 'personal',
      });

      db.prepare(
        `INSERT INTO user_sessions (id, user_id, token_hash, active_workspace_id, user_agent, ip_address, expires_at, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        sessionId,
        userId,
        sessionTokenHash,
        workspaceId,
        String(req.headers['user-agent'] ?? 'unknown').slice(0, 200),
        req.ip ?? 'unknown',
        expiresAt,
        now,
        now
      );

      recordAuditEvent(db, {
        workspaceId,
        actorUserId: userId,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'auth.registered',
        resourceType: 'user',
        resourceId: userId,
        outcome: 'success',
        metadata: { useCase },
        forbiddenSecrets: [password],
      });
    });

    setSessionCookie(req, res, rawSessionToken);
    const workspaces = getUserWorkspaces(userId);
    res.status(201).json({
      user: { id: userId, email, displayName },
      activeWorkspace: workspaces[0],
      workspaces,
    });
  });

  // Sign in
  app.post('/api/v1/auth/login', (req: AuthenticatedRequest, res: Response) => {
    const email = validateEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const user = db
      .prepare(
        `SELECT id, email, display_name, password_hash, password_salt, failed_login_attempts, locked_until, status
         FROM users WHERE email = ?`
      )
      .get(email) as
      | {
          id: string;
          email: string;
          display_name: string;
          password_hash: string;
          password_salt: string;
          failed_login_attempts: number;
          locked_until: string | null;
          status: string;
        }
      | undefined;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (user?.status === 'suspended') {
      res.status(403).json({
        error: 'Account has been suspended by incident response administrators.',
        code: 'ACCOUNT_SUSPENDED',
      });
      return;
    }

    if (user?.locked_until && user.locked_until > nowIso) {
      res.status(429).json({
        error: 'Account temporarily locked due to repeated failed sign-in attempts.',
        code: 'ACCOUNT_LOCKED',
      });
      return;
    }

    if (!user || !verifyPassword(password, user.password_hash, user.password_salt)) {
      if (user) {
        const attempts = user.failed_login_attempts + 1;
        const lockedUntil = attempts >= 5 ? new Date(nowMs + 5 * 60_000).toISOString() : null;
        db.prepare(
          `UPDATE users SET failed_login_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?`
        ).run(attempts, lockedUntil, nowIso, user.id);

        recordAuditEvent(db, {
          workspaceId: null,
          actorUserId: user.id,
          correlationId: req.correlationId ?? crypto.randomUUID(),
          action: 'auth.login_failed',
          resourceType: 'session',
          outcome: 'denied',
          metadata: { attempts },
          forbiddenSecrets: [password],
        });
      }
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const workspaces = getUserWorkspaces(user.id);
    const defaultWorkspaceId = workspaces[0]?.id ?? null;
    const sessionId = crypto.randomUUID();
    const expiresAt = new Date(nowMs + SESSION_TTL_MS).toISOString();
    const { raw: rawSessionToken, hash: sessionTokenHash } = generateOpaqueToken();

    withTransaction(db, () => {
      db.prepare(
        `UPDATE users SET failed_login_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?`
      ).run(nowIso, user.id);

      db.prepare(
        `INSERT INTO user_sessions (id, user_id, token_hash, active_workspace_id, user_agent, ip_address, expires_at, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        sessionId,
        user.id,
        sessionTokenHash,
        defaultWorkspaceId,
        String(req.headers['user-agent'] ?? 'unknown').slice(0, 200),
        req.ip ?? 'unknown',
        expiresAt,
        nowIso,
        nowIso
      );

      recordAuditEvent(db, {
        workspaceId: defaultWorkspaceId,
        actorUserId: user.id,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'auth.login',
        resourceType: 'session',
        resourceId: sessionId,
        outcome: 'success',
        forbiddenSecrets: [password],
      });
    });

    setSessionCookie(req, res, rawSessionToken);
    res.json({
      user: { id: user.id, email: user.email, displayName: user.display_name },
      activeWorkspace: workspaces[0] ?? null,
      workspaces,
    });
  });

  // Non-throwing SPA session check (returns 200 authenticated:false when unauthenticated)
  app.get('/api/v1/auth/session', (req: AuthenticatedRequest, res: Response) => {
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    if (!rawToken) {
      res.json({ authenticated: false, user: null, activeWorkspace: null, workspaces: [] });
      return;
    }

    const tokenHash = hashToken(rawToken);
    const nowIso = new Date().toISOString();
    const sessionRow = db
      .prepare(
        `SELECT s.id AS session_id, s.user_id, s.active_workspace_id, s.expires_at, s.revoked_at,
                u.email, u.display_name
         FROM user_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`
      )
      .get(tokenHash) as
      | {
          session_id: string;
          user_id: string;
          active_workspace_id: string | null;
          expires_at: string;
          revoked_at: string | null;
          email: string;
          display_name: string;
        }
      | undefined;

    if (!sessionRow || sessionRow.revoked_at || sessionRow.expires_at <= nowIso) {
      res.json({ authenticated: false, user: null, activeWorkspace: null, workspaces: [] });
      return;
    }

    const workspaces = getUserWorkspaces(sessionRow.user_id);
    const activeWorkspace = resolveActiveWorkspace(
      sessionRow.user_id,
      sessionRow.active_workspace_id
    );
    res.json({
      authenticated: true,
      user: {
        id: sessionRow.user_id,
        email: sessionRow.email,
        displayName: sessionRow.display_name,
      },
      activeWorkspace,
      workspaces,
      sessionId: sessionRow.session_id,
    });
  });

  // Current authenticated identity & workspace state
  app.get('/api/v1/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const authUser = req.authUser!;
    const workspaces = getUserWorkspaces(authUser.id);
    const activeWorkspace = resolveActiveWorkspace(authUser.id, authUser.activeWorkspaceId);
    res.json({
      user: {
        id: authUser.id,
        email: authUser.email,
        displayName: authUser.displayName,
      },
      activeWorkspace,
      workspaces,
      sessionId: authUser.sessionId,
    });
  });

  // Rotate current session token
  app.post('/api/v1/auth/rotate', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const authUser = req.authUser!;
    const newSessionId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    const { raw: rawSessionToken, hash: sessionTokenHash } = generateOpaqueToken();

    withTransaction(db, () => {
      db.prepare(`UPDATE user_sessions SET revoked_at = ? WHERE id = ? AND user_id = ?`).run(
        nowIso,
        authUser.sessionId,
        authUser.id
      );

      db.prepare(
        `INSERT INTO user_sessions (id, user_id, token_hash, active_workspace_id, user_agent, ip_address, expires_at, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        newSessionId,
        authUser.id,
        sessionTokenHash,
        authUser.activeWorkspaceId,
        String(req.headers['user-agent'] ?? 'unknown').slice(0, 200),
        req.ip ?? 'unknown',
        expiresAt,
        nowIso,
        nowIso
      );

      recordAuditEvent(db, {
        workspaceId: authUser.activeWorkspaceId,
        actorUserId: authUser.id,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'auth.session_rotated',
        resourceType: 'session',
        resourceId: newSessionId,
        outcome: 'success',
      });
    });

    setSessionCookie(req, res, rawSessionToken);
    res.json({ sessionId: newSessionId, rotatedAt: nowIso });
  });

  // Sign out (revoke current session)
  app.post('/api/v1/auth/logout', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const authUser = req.authUser!;
    const nowIso = new Date().toISOString();
    db.prepare(`UPDATE user_sessions SET revoked_at = ? WHERE id = ? AND user_id = ?`).run(
      nowIso,
      authUser.sessionId,
      authUser.id
    );
    recordAuditEvent(db, {
      workspaceId: authUser.activeWorkspaceId,
      actorUserId: authUser.id,
      correlationId: req.correlationId ?? crypto.randomUUID(),
      action: 'auth.logout',
      resourceType: 'session',
      resourceId: authUser.sessionId,
      outcome: 'success',
    });
    clearSessionCookie(req, res);
    res.json({ loggedOut: true });
  });

  // List sessions for current user
  app.get('/api/v1/auth/sessions', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const authUser = req.authUser!;
    const rows = db
      .prepare(
        `SELECT id, active_workspace_id AS activeWorkspaceId, user_agent AS userAgent,
                ip_address AS ipAddress, expires_at AS expiresAt, revoked_at AS revokedAt,
                created_at AS createdAt, last_seen_at AS lastSeenAt
         FROM user_sessions
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT 25`
      )
      .all(authUser.id) as Array<Record<string, unknown>>;

    res.json({
      sessions: rows.map((row) => ({
        ...row,
        isCurrent: row.id === authUser.sessionId,
      })),
    });
  });

  // Revoke a specific session belonging to the current user
  app.post(
    '/api/v1/auth/sessions/:sessionId/revoke',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const authUser = req.authUser!;
      const targetSessionId = String(req.params.sessionId || '');
      const nowIso = new Date().toISOString();

      const result = db
        .prepare(
          `UPDATE user_sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
        )
        .run(nowIso, targetSessionId, authUser.id);

      if (result.changes === 0) {
        res.status(404).json({ error: 'Active session not found.' });
        return;
      }

      recordAuditEvent(db, {
        workspaceId: authUser.activeWorkspaceId,
        actorUserId: authUser.id,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'auth.session_revoked',
        resourceType: 'session',
        resourceId: targetSessionId,
        outcome: 'success',
      });

      if (targetSessionId === authUser.sessionId) {
        clearSessionCookie(req, res);
      }

      res.json({ revoked: true, sessionId: targetSessionId });
    }
  );

  // List user's workspaces
  app.get('/api/v1/workspaces', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const workspaces = getUserWorkspaces(req.authUser!.id);
    res.json({ workspaces });
  });

  // Create personal or organization workspace
  app.post('/api/v1/workspaces', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const authUser = req.authUser!;
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const workspaceType =
      req.body?.workspaceType === 'personal' ? 'personal' : 'organization';
    const useCase: WorkspaceUseCase = VALID_USE_CASES.includes(req.body?.useCase)
      ? req.body.useCase
      : workspaceType === 'personal'
      ? 'individual'
      : 'business';

    if (name.length < 2 || name.length > 80) {
      res.status(400).json({ error: 'Workspace name must be between 2 and 80 characters.' });
      return;
    }

    const workspaceId = crypto.randomUUID();
    const memberId = crypto.randomUUID();
    const role: WorkspaceRole =
      workspaceType === 'personal' ? 'personal_owner' : 'workspace_owner';
    const now = new Date().toISOString();

    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO workspaces (id, name, slug, workspace_type, use_case, owner_user_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(workspaceId, name, slugify(name), workspaceType, useCase, authUser.id, now, now);

      db.prepare(
        `INSERT INTO workspace_members (id, workspace_id, user_id, role, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?)`
      ).run(memberId, workspaceId, authUser.id, role, now, now);

      ensureWorkspaceDefaults(db, {
        workspaceId,
        ownerUserId: authUser.id,
        ownerEmail: authUser.email,
        workspaceType,
      });

      db.prepare(
        `UPDATE user_sessions SET active_workspace_id = ? WHERE id = ? AND user_id = ?`
      ).run(workspaceId, authUser.sessionId, authUser.id);

      recordAuditEvent(db, {
        workspaceId,
        actorUserId: authUser.id,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'workspace.created',
        resourceType: 'workspace',
        resourceId: workspaceId,
        outcome: 'success',
        metadata: { workspaceType, useCase },
      });
    });

    const workspaces = getUserWorkspaces(authUser.id);
    const created = workspaces.find((w) => w.id === workspaceId) ?? null;
    res.status(201).json({ workspace: created, workspaces });
  });

  // Switch active workspace (verifies DB membership!)
  app.post(
    '/api/v1/workspaces/:workspaceId/switch',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const authUser = req.authUser!;
      const ctx = resolveTenantContext(db, {
        userId: authUser.id,
        workspaceId: String(req.params.workspaceId || ''),
        requiredPermission: 'workspace:read',
        correlationId: req.correlationId!,
      });

      db.prepare(
        `UPDATE user_sessions SET active_workspace_id = ? WHERE id = ? AND user_id = ?`
      ).run(ctx.workspaceId, authUser.sessionId, authUser.id);

      const workspaces = getUserWorkspaces(authUser.id);
      const activeWorkspace = workspaces.find((w) => w.id === ctx.workspaceId) ?? null;
      res.json({ activeWorkspace, workspaces });
    }
  );

  // List workspace members
  app.get(
    '/api/v1/workspaces/:workspaceId/members',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = resolveTenantContext(db, {
        userId: req.authUser!.id,
        workspaceId: String(req.params.workspaceId || ''),
        requiredPermission: 'members:read',
        correlationId: req.correlationId!,
      });

      const members = db
        .prepare(
          `SELECT wm.id, wm.user_id AS userId, wm.role, wm.status, wm.created_at AS createdAt,
                  u.email, u.display_name AS displayName
           FROM workspace_members wm
           JOIN users u ON u.id = wm.user_id
           WHERE wm.workspace_id = ? AND wm.status = 'active'
           ORDER BY wm.created_at ASC`
        )
        .all(ctx.workspaceId);

      res.json({ members });
    }
  );

  // List pending & past invitations for workspace
  app.get(
    '/api/v1/workspaces/:workspaceId/invitations',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = resolveTenantContext(db, {
        userId: req.authUser!.id,
        workspaceId: String(req.params.workspaceId || ''),
        requiredPermission: 'members:read',
        correlationId: req.correlationId!,
      });

      const invitations = db
        .prepare(
          `SELECT i.id, i.workspace_id AS workspaceId, i.invited_email AS invitedEmail,
                  i.role, i.status, i.expires_at AS expiresAt, i.created_at AS createdAt,
                  u.display_name AS invitedByName
           FROM workspace_invitations i
           JOIN users u ON u.id = i.invited_by_user_id
           WHERE i.workspace_id = ?
           ORDER BY i.created_at DESC`
        )
        .all(ctx.workspaceId);

      res.json({ invitations });
    }
  );

  // Create workspace invitation
  app.post(
    '/api/v1/workspaces/:workspaceId/invitations',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = resolveTenantContext(db, {
        userId: req.authUser!.id,
        workspaceId: String(req.params.workspaceId || ''),
        requiredPermission: 'members:invite',
        correlationId: req.correlationId!,
      });

      if (ctx.workspaceType !== 'organization') {
        res.status(400).json({
          error: 'Personal workspaces do not support team invitations. Create an organization workspace.',
        });
        return;
      }

      const invitedEmail = validateEmail(req.body?.email);
      const role = req.body?.role as WorkspaceRole;

      if (!invitedEmail) {
        res.status(400).json({ error: 'Valid invitee email is required.' });
        return;
      }
      if (!canAssignRole(ctx.role, role)) {
        res.status(403).json({
          error: `Your role (${ROLE_LABELS[ctx.role]}) cannot assign the '${role}' role.`,
        });
        return;
      }

      const alreadyMember = db
        .prepare(
          `SELECT wm.id FROM workspace_members wm
           JOIN users u ON u.id = wm.user_id
           WHERE wm.workspace_id = ? AND u.email = ? AND wm.status = 'active'`
        )
        .get(ctx.workspaceId, invitedEmail);

      if (alreadyMember) {
        res.status(409).json({ error: 'This user is already an active member of this workspace.' });
        return;
      }

      const inviteId = crypto.randomUUID();
      const { raw: inviteCode, hash: tokenHash } = generateOpaqueToken();
      const now = new Date().toISOString();
      const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();

      withTransaction(db, () => {
        db.prepare(
          `INSERT INTO workspace_invitations (id, workspace_id, invited_email, role, token_hash, invited_by_user_id, status, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
        ).run(inviteId, ctx.workspaceId, invitedEmail, role, tokenHash, ctx.userId, expiresAt, now);

        recordAuditEvent(db, {
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.userId,
          correlationId: req.correlationId ?? crypto.randomUUID(),
          action: 'member.invited',
          resourceType: 'invitation',
          resourceId: inviteId,
          outcome: 'success',
          metadata: { invitedEmail, role },
        });
      });

      res.status(201).json({
        invitation: {
          id: inviteId,
          workspaceId: ctx.workspaceId,
          invitedEmail,
          role,
          status: 'pending',
          expiresAt,
          createdAt: now,
        },
        inviteCode,
      });
    }
  );

  // Accept invitation (enforces invited_email === authenticated user's email)
  app.post('/api/v1/invitations/accept', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const authUser = req.authUser!;
    const inviteCode = typeof req.body?.inviteCode === 'string' ? req.body.inviteCode.trim() : '';
    if (!inviteCode) {
      res.status(400).json({ error: 'Invitation code is required.' });
      return;
    }

    const tokenHash = hashToken(inviteCode);
    const nowIso = new Date().toISOString();

    const invite = db
      .prepare(
        `SELECT id, workspace_id, invited_email, role, status, expires_at
         FROM workspace_invitations WHERE token_hash = ?`
      )
      .get(tokenHash) as
      | {
          id: string;
          workspace_id: string;
          invited_email: string;
          role: WorkspaceRole;
          status: string;
          expires_at: string;
        }
      | undefined;

    if (!invite || invite.status !== 'pending' || invite.expires_at <= nowIso) {
      res.status(404).json({ error: 'Invitation code is invalid, already used, or expired.' });
      return;
    }

    if (invite.invited_email !== authUser.email) {
      recordAuditEvent(db, {
        workspaceId: invite.workspace_id,
        actorUserId: authUser.id,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'security.invite_email_mismatch',
        resourceType: 'invitation',
        resourceId: invite.id,
        outcome: 'denied',
      });
      res.status(403).json({
        error: 'This invitation was issued for a different email address.',
      });
      return;
    }

    withTransaction(db, () => {
      const existingMember = db
        .prepare(
          `SELECT id FROM workspace_members WHERE workspace_id = ? AND user_id = ?`
        )
        .get(invite.workspace_id, authUser.id) as { id: string } | undefined;

      if (existingMember) {
        db.prepare(
          `UPDATE workspace_members SET role = ?, status = 'active', updated_at = ? WHERE id = ?`
        ).run(invite.role, nowIso, existingMember.id);
      } else {
        db.prepare(
          `INSERT INTO workspace_members (id, workspace_id, user_id, role, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'active', ?, ?)`
        ).run(crypto.randomUUID(), invite.workspace_id, authUser.id, invite.role, nowIso, nowIso);
      }

      db.prepare(`UPDATE workspace_invitations SET status = 'accepted' WHERE id = ?`).run(
        invite.id
      );

      db.prepare(`UPDATE user_sessions SET active_workspace_id = ? WHERE id = ? AND user_id = ?`).run(
        invite.workspace_id,
        authUser.sessionId,
        authUser.id
      );

      recordAuditEvent(db, {
        workspaceId: invite.workspace_id,
        actorUserId: authUser.id,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'member.joined',
        resourceType: 'workspace_member',
        resourceId: authUser.id,
        outcome: 'success',
        metadata: { role: invite.role },
      });
    });

    const workspaces = getUserWorkspaces(authUser.id);
    const activeWorkspace = workspaces.find((w) => w.id === invite.workspace_id) ?? null;
    res.json({ activeWorkspace, workspaces });
  });

  // Update member role
  app.patch(
    '/api/v1/workspaces/:workspaceId/members/:memberId',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = resolveTenantContext(db, {
        userId: req.authUser!.id,
        workspaceId: String(req.params.workspaceId || ''),
        requiredPermission: 'members:manage',
        correlationId: req.correlationId!,
      });

      const memberId = String(req.params.memberId || '');
      const nextRole = req.body?.role as WorkspaceRole;

      const target = db
        .prepare(
          `SELECT id, user_id, role, status FROM workspace_members WHERE id = ? AND workspace_id = ?`
        )
        .get(memberId, ctx.workspaceId) as
        | { id: string; user_id: string; role: WorkspaceRole; status: string }
        | undefined;

      if (!target || target.status !== 'active') {
        res.status(404).json({ error: 'Workspace member not found.' });
        return;
      }

      if (!canManageMember(ctx.role, target.role) || !canAssignRole(ctx.role, nextRole)) {
        res.status(403).json({ error: 'Insufficient permissions for this role change.' });
        return;
      }

      const nowIso = new Date().toISOString();
      db.prepare(`UPDATE workspace_members SET role = ?, updated_at = ? WHERE id = ? AND workspace_id = ?`).run(
        nextRole,
        nowIso,
        target.id,
        ctx.workspaceId
      );

      recordAuditEvent(db, {
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.userId,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'member.role_updated',
        resourceType: 'workspace_member',
        resourceId: target.id,
        outcome: 'success',
        metadata: { previousRole: target.role, nextRole },
      });

      res.json({ updated: true, memberId: target.id, role: nextRole });
    }
  );

  // Remove member (immediately revokes workspace access)
  app.delete(
    '/api/v1/workspaces/:workspaceId/members/:memberId',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = resolveTenantContext(db, {
        userId: req.authUser!.id,
        workspaceId: String(req.params.workspaceId || ''),
        requiredPermission: 'members:manage',
        correlationId: req.correlationId!,
      });

      const memberId = String(req.params.memberId || '');
      const target = db
        .prepare(
          `SELECT id, user_id, role, status FROM workspace_members WHERE id = ? AND workspace_id = ?`
        )
        .get(memberId, ctx.workspaceId) as
        | { id: string; user_id: string; role: WorkspaceRole; status: string }
        | undefined;

      if (!target || target.status !== 'active') {
        res.status(404).json({ error: 'Workspace member not found.' });
        return;
      }

      if (!canManageMember(ctx.role, target.role)) {
        res.status(403).json({ error: 'Cannot remove this workspace member.' });
        return;
      }

      const nowIso = new Date().toISOString();
      const revokedKeyIds: string[] = [];
      withTransaction(db, () => {
        db.prepare(
          `UPDATE workspace_members SET status = 'revoked', updated_at = ? WHERE id = ? AND workspace_id = ?`
        ).run(nowIso, target.id, ctx.workspaceId);

        db.prepare(
          `DELETE FROM seat_allocations WHERE workspace_id = ? AND user_id = ?`
        ).run(ctx.workspaceId, target.user_id);

        const userKeys = db
          .prepare(`SELECT id FROM api_keys WHERE workspace_id = ? AND user_id = ? AND status = 'active'`)
          .all(ctx.workspaceId, target.user_id) as Array<{ id: string }>;
        for (const k of userKeys) {
          revokedKeyIds.push(k.id);
        }
        db.prepare(
          `UPDATE api_keys SET status = 'revoked', revoked_at = ? WHERE workspace_id = ? AND user_id = ? AND status = 'active'`
        ).run(nowIso, ctx.workspaceId, target.user_id);

        db.prepare(
          `UPDATE user_sessions SET active_workspace_id = NULL WHERE user_id = ? AND active_workspace_id = ?`
        ).run(target.user_id, ctx.workspaceId);

        recordAuditEvent(db, {
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.userId,
          correlationId: req.correlationId ?? crypto.randomUUID(),
          action: 'member.removed',
          resourceType: 'workspace_member',
          resourceId: target.id,
          outcome: 'success',
          metadata: { removedUserId: target.user_id },
        });
      });

      for (const keyId of revokedKeyIds) {
        mcpGateway.revokeWorkspaceTokenSessions(keyId);
      }

      res.json({ removed: true, memberId: target.id });
    }
  );

  // MARCO-POLIT Vault: List credential metadata (NEVER returns plaintext or encrypted blobs)
  app.get(
    '/api/v1/workspaces/:workspaceId/vault',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = resolveTenantContext(db, {
        userId: req.authUser!.id,
        workspaceId: String(req.params.workspaceId || ''),
        requiredPermission: 'vault:read_meta',
        correlationId: req.correlationId!,
      });

      const rows = db
        .prepare(
          `SELECT vc.id, vc.workspace_id AS workspaceId, vc.owner_user_id AS ownerUserId,
                  u.display_name AS ownerName, vc.scope, vc.provider, vc.label,
                  vc.credential_type AS credentialType, vc.masked_hint AS maskedHint,
                  vc.key_version AS keyVersion, vc.status, vc.created_at AS createdAt,
                  vc.rotated_at AS rotatedAt, vc.revoked_at AS revokedAt
           FROM vault_credentials vc
           JOIN users u ON u.id = vc.owner_user_id
           WHERE vc.workspace_id = ?
             AND (vc.scope IN ('shared_workspace', 'org_managed') OR vc.owner_user_id = ?)
           ORDER BY vc.created_at DESC`
        )
        .all(ctx.workspaceId, ctx.userId);

      res.json({ credentials: rows });
    }
  );

  // MARCO-POLIT Vault: Add envelope-encrypted credential
  app.post(
    '/api/v1/workspaces/:workspaceId/vault',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = resolveTenantContext(db, {
        userId: req.authUser!.id,
        workspaceId: String(req.params.workspaceId || ''),
        requiredPermission: 'vault:read_meta',
        correlationId: req.correlationId!,
      });

      const provider = typeof req.body?.provider === 'string' ? req.body.provider.trim() : '';
      const label = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
      const secret = typeof req.body?.secret === 'string' ? req.body.secret : '';
      const scope = req.body?.scope as 'personal' | 'shared_workspace' | 'org_managed';
      const credentialType = req.body?.credentialType as
        | 'ai_api_key'
        | 'app_api_key'
        | 'oauth_token'
        | 'mcp_token';

      if (!['personal', 'shared_workspace', 'org_managed'].includes(scope)) {
        res.status(400).json({ error: 'Invalid credential scope.' });
        return;
      }
      if (scope === 'personal' && !hasPermission(ctx.role, 'vault:write_personal')) {
        res.status(403).json({ error: 'Your role cannot store personal credentials.' });
        return;
      }
      if (
        (scope === 'shared_workspace' || scope === 'org_managed') &&
        !hasPermission(ctx.role, 'vault:write_shared')
      ) {
        res.status(403).json({ error: 'Your role cannot store shared workspace credentials.' });
        return;
      }
      if (
        (scope === 'shared_workspace' || scope === 'org_managed') &&
        ctx.workspaceType === 'personal'
      ) {
        res.status(400).json({
          error: 'Personal workspaces only support personal credentials.',
        });
        return;
      }
      if (!['ai_api_key', 'app_api_key', 'oauth_token', 'mcp_token'].includes(credentialType)) {
        res.status(400).json({ error: 'Invalid credential type.' });
        return;
      }
      if (provider.length < 2 || provider.length > 50 || label.length < 2 || label.length > 80) {
        res.status(400).json({ error: 'Provider and label must be 2–80 characters.' });
        return;
      }
      if (secret.trim().length < 4 || secret.length > 4096) {
        res.status(400).json({ error: 'Secret value must be between 4 and 4096 characters.' });
        return;
      }

      const credentialId = crypto.randomUUID();
      const envelope = encryptSecret(secret, {
        workspaceId: ctx.workspaceId,
        credentialId,
        provider,
      });
      const now = new Date().toISOString();

      withTransaction(db, () => {
        db.prepare(
          `INSERT INTO vault_credentials (
            id, workspace_id, owner_user_id, scope, provider, label, credential_type,
            masked_hint, ciphertext, iv, auth_tag, wrapped_dek, dek_iv, dek_auth_tag,
            key_version, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
        ).run(
          credentialId,
          ctx.workspaceId,
          ctx.userId,
          scope,
          provider,
          label,
          credentialType,
          envelope.maskedHint,
          envelope.ciphertext,
          envelope.iv,
          envelope.authTag,
          envelope.wrappedDek,
          envelope.dekIv,
          envelope.dekAuthTag,
          envelope.keyVersion,
          now
        );

        recordAuditEvent(db, {
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.userId,
          correlationId: req.correlationId ?? crypto.randomUUID(),
          action: 'vault.credential_created',
          resourceType: 'vault_credential',
          resourceId: credentialId,
          outcome: 'success',
          metadata: { provider, scope, credentialType, keyVersion: envelope.keyVersion },
          forbiddenSecrets: [secret],
        });
      });

      res.status(201).json({
        credential: {
          id: credentialId,
          workspaceId: ctx.workspaceId,
          ownerUserId: ctx.userId,
          ownerName: req.authUser!.displayName,
          scope,
          provider,
          label,
          credentialType,
          maskedHint: envelope.maskedHint,
          keyVersion: envelope.keyVersion,
          status: 'active',
          createdAt: now,
          rotatedAt: null,
          revokedAt: null,
        },
      });
    }
  );

  // MARCO-POLIT Vault: Rotate credential secret & increment key version
  app.post(
    '/api/v1/workspaces/:workspaceId/vault/:credentialId/rotate',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = resolveTenantContext(db, {
        userId: req.authUser!.id,
        workspaceId: String(req.params.workspaceId || ''),
        requiredPermission: 'vault:rotate',
        correlationId: req.correlationId!,
      });

      const credentialId = String(req.params.credentialId || '');
      const newSecret = typeof req.body?.secret === 'string' ? req.body.secret : '';
      if (newSecret.trim().length < 4 || newSecret.length > 4096) {
        res.status(400).json({ error: 'Replacement secret must be 4–4096 characters.' });
        return;
      }

      const existing = db
        .prepare(
          `SELECT id, owner_user_id, scope, provider, key_version, status
           FROM vault_credentials WHERE id = ? AND workspace_id = ?`
        )
        .get(credentialId, ctx.workspaceId) as
        | {
            id: string;
            owner_user_id: string;
            scope: string;
            provider: string;
            key_version: number;
            status: string;
          }
        | undefined;

      if (!existing || existing.status !== 'active') {
        res.status(404).json({ error: 'Active credential not found in this workspace.' });
        return;
      }

      if (existing.scope === 'personal' && existing.owner_user_id !== ctx.userId) {
        res.status(403).json({ error: 'Personal credentials can only be rotated by their owner.' });
        return;
      }

      const nextVersion = existing.key_version + 1;
      const envelope = encryptSecret(
        newSecret,
        { workspaceId: ctx.workspaceId, credentialId: existing.id, provider: existing.provider },
        { keyVersion: nextVersion }
      );
      const now = new Date().toISOString();

      withTransaction(db, () => {
        db.prepare(
          `UPDATE vault_credentials
           SET masked_hint = ?, ciphertext = ?, iv = ?, auth_tag = ?,
               wrapped_dek = ?, dek_iv = ?, dek_auth_tag = ?,
               key_version = ?, rotated_at = ?
           WHERE id = ? AND workspace_id = ?`
        ).run(
          envelope.maskedHint,
          envelope.ciphertext,
          envelope.iv,
          envelope.authTag,
          envelope.wrappedDek,
          envelope.dekIv,
          envelope.dekAuthTag,
          envelope.keyVersion,
          now,
          existing.id,
          ctx.workspaceId
        );

        recordAuditEvent(db, {
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.userId,
          correlationId: req.correlationId ?? crypto.randomUUID(),
          action: 'vault.credential_rotated',
          resourceType: 'vault_credential',
          resourceId: existing.id,
          outcome: 'success',
          metadata: { provider: existing.provider, keyVersion: nextVersion },
          forbiddenSecrets: [newSecret],
        });
      });

      res.json({
        rotated: true,
        credentialId: existing.id,
        maskedHint: envelope.maskedHint,
        keyVersion: nextVersion,
        rotatedAt: now,
      });
    }
  );

  // MARCO-POLIT Vault: Revoke & shred ciphertext
  app.delete(
    '/api/v1/workspaces/:workspaceId/vault/:credentialId',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = resolveTenantContext(db, {
        userId: req.authUser!.id,
        workspaceId: String(req.params.workspaceId || ''),
        requiredPermission: 'vault:read_meta',
        correlationId: req.correlationId!,
      });

      const credentialId = String(req.params.credentialId || '');
      const existing = db
        .prepare(
          `SELECT id, owner_user_id, scope, provider, status
           FROM vault_credentials WHERE id = ? AND workspace_id = ?`
        )
        .get(credentialId, ctx.workspaceId) as
        | { id: string; owner_user_id: string; scope: string; provider: string; status: string }
        | undefined;

      if (!existing) {
        res.status(404).json({ error: 'Credential not found in this workspace.' });
        return;
      }

      const isOwnerPersonal = existing.scope === 'personal' && existing.owner_user_id === ctx.userId;
      if (!isOwnerPersonal && !hasPermission(ctx.role, 'vault:revoke')) {
        res.status(403).json({ error: 'Insufficient permissions to revoke this credential.' });
        return;
      }
      if (existing.scope === 'personal' && existing.owner_user_id !== ctx.userId) {
        res.status(403).json({ error: 'Personal credentials can only be revoked by their owner.' });
        return;
      }

      const now = new Date().toISOString();
      withTransaction(db, () => {
        db.prepare(
          `UPDATE vault_credentials
           SET status = 'revoked', revoked_at = ?, ciphertext = 'REVOKED', wrapped_dek = 'REVOKED',
               iv = 'REVOKED', auth_tag = 'REVOKED', dek_iv = 'REVOKED', dek_auth_tag = 'REVOKED'
           WHERE id = ? AND workspace_id = ?`
        ).run(now, existing.id, ctx.workspaceId);

        recordAuditEvent(db, {
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.userId,
          correlationId: req.correlationId ?? crypto.randomUUID(),
          action: 'vault.credential_revoked',
          resourceType: 'vault_credential',
          resourceId: existing.id,
          outcome: 'success',
          metadata: { provider: existing.provider, scope: existing.scope },
        });
      });

      res.json({ revoked: true, credentialId: existing.id, revokedAt: now });
    }
  );

  // MARCO-POLIT Logs: Tenant-scoped audit history
  app.get(
    '/api/v1/workspaces/:workspaceId/audit',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = resolveTenantContext(db, {
        userId: req.authUser!.id,
        workspaceId: String(req.params.workspaceId || ''),
        requiredPermission: 'audit:read',
        correlationId: req.correlationId!,
      });

      const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
      const outcome = typeof req.query.outcome === 'string' ? req.query.outcome : 'all';

      const rows = db
        .prepare(
          `SELECT a.id, a.workspace_id AS workspaceId, a.actor_user_id AS actorUserId,
                  u.email AS actorEmail, u.display_name AS actorName,
                  a.correlation_id AS correlationId, a.action, a.resource_type AS resourceType,
                  a.resource_id AS resourceId, a.outcome, a.metadata_json AS metadataJson,
                  a.created_at AS createdAt
           FROM audit_logs a
           LEFT JOIN users u ON u.id = a.actor_user_id
           WHERE a.workspace_id = ?
           ORDER BY a.created_at DESC
           LIMIT 100`
        )
        .all(ctx.workspaceId) as Array<{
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
        metadataJson: string;
        createdAt: string;
      }>;

      const filtered = rows
        .map((r) => ({
          ...r,
          metadata: (() => {
            try {
              return JSON.parse(r.metadataJson) as Record<string, unknown>;
            } catch {
              return {};
            }
          })(),
        }))
        .filter((r) => {
          if (outcome !== 'all' && r.outcome !== outcome) return false;
          if (!q) return true;
          return (
            r.action.toLowerCase().includes(q) ||
            r.resourceType.toLowerCase().includes(q) ||
            (r.actorEmail ?? '').toLowerCase().includes(q) ||
            r.correlationId.toLowerCase().includes(q)
          );
        });

      res.json({ logs: filtered });
    }
  );

  // Account profile correction (display name)
  app.patch('/api/v1/account', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const authUser = req.authUser!;
    const displayName =
      typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
    if (displayName.length < 2 || displayName.length > 80) {
      res.status(400).json({ error: 'Display name must be between 2 and 80 characters.' });
      return;
    }

    const now = new Date().toISOString();
    withTransaction(db, () => {
      db.prepare(`UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?`).run(
        displayName,
        now,
        authUser.id
      );

      recordAuditEvent(db, {
        workspaceId: authUser.activeWorkspaceId,
        actorUserId: authUser.id,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'account.profile_updated',
        resourceType: 'user',
        resourceId: authUser.id,
        outcome: 'success',
        metadata: { updatedFields: ['displayName'] },
      });
    });

    res.json({
      user: {
        id: authUser.id,
        email: authUser.email,
        displayName,
      },
    });
  });

  // Account data export (non-secret metadata + personal documents & actor audit history)
  app.get('/api/v1/account/export', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const authUser = req.authUser!;
    const workspaces = getUserWorkspaces(authUser.id);
    const personalWsIds = workspaces
      .filter((w) => w.workspaceType === 'personal')
      .map((w) => w.id);

    const credentials = db
      .prepare(
        `SELECT id, workspace_id AS workspaceId, scope, provider, label, credential_type AS credentialType,
                masked_hint AS maskedHint, key_version AS keyVersion, status, created_at AS createdAt
         FROM vault_credentials WHERE owner_user_id = ?`
      )
      .all(authUser.id);

    const personalDocuments =
      personalWsIds.length > 0
        ? db
            .prepare(
              `SELECT id, workspace_id AS workspaceId, title, content, created_at AS createdAt, updated_at AS updatedAt
               FROM workspace_docs WHERE workspace_id IN (${personalWsIds.map(() => '?').join(', ')})`
            )
            .all(...personalWsIds)
        : [];

    const recentAuditEvents = db
      .prepare(
        `SELECT id, workspace_id AS workspaceId, action, resource_type AS resourceType,
                resource_id AS resourceId, outcome, created_at AS createdAt
         FROM audit_logs WHERE actor_user_id = ? ORDER BY created_at DESC LIMIT 200`
      )
      .all(authUser.id);

    res.json({
      exportedAt: new Date().toISOString(),
      user: {
        id: authUser.id,
        email: authUser.email,
        displayName: authUser.displayName,
      },
      workspaces,
      ownedCredentialMetadata: credentials,
      personalDocuments,
      recentAuditEvents,
    });
  });

  // Account deletion (with password confirmation & immediate MCP session teardown)
  app.delete('/api/v1/account', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const authUser = req.authUser!;
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!password) {
      res.status(400).json({ error: 'Password confirmation is required to delete your account.' });
      return;
    }

    const userRow = db
      .prepare(`SELECT password_hash, password_salt FROM users WHERE id = ?`)
      .get(authUser.id) as { password_hash: string; password_salt: string } | undefined;

    if (!userRow || !verifyPassword(password, userRow.password_hash, userRow.password_salt)) {
      res.status(403).json({ error: 'Password confirmation did not match.' });
      return;
    }

    const blockedOrg = db
      .prepare(
        `SELECT w.name FROM workspaces w
         JOIN workspace_members wm ON wm.workspace_id = w.id
         WHERE w.workspace_type = 'organization' AND w.owner_user_id = ?
           AND (SELECT COUNT(*) FROM workspace_members m2 WHERE m2.workspace_id = w.id AND m2.status = 'active' AND m2.user_id != ?) > 0`
      )
      .get(authUser.id, authUser.id) as { name: string } | undefined;

    if (blockedOrg) {
      res.status(409).json({
        error: `Remove other members or transfer ownership of "${blockedOrg.name}" before deleting your account.`,
      });
      return;
    }

    mcpGateway.revokeUserSessions(authUser.id);

    withTransaction(db, () => {
      db.prepare(`DELETE FROM users WHERE id = ?`).run(authUser.id);
    });

    clearSessionCookie(req, res);
    res.json({ deleted: true });
  });

  // Non-production deterministic sandbox tenant seeder for two-tenant evaluation
  if (process.env.NODE_ENV !== 'production') {
    app.post('/api/v1/sandbox/seed', (req: AuthenticatedRequest, res: Response) => {
      const demoPassword = 'OneSandbox#2026';
      const now = new Date().toISOString();

      const ensureTenant = (opts: {
        email: string;
        displayName: string;
        orgName: string;
        useCase: WorkspaceUseCase;
        provider: string;
        secretLabel: string;
        secretValue: string;
      }) => {
        const existing = db
          .prepare(`SELECT id, email, display_name FROM users WHERE email = ?`)
          .get(opts.email) as { id: string; email: string; display_name: string } | undefined;
        if (existing) {
          return existing;
        }

        const userId = crypto.randomUUID();
        const personalWsId = crypto.randomUUID();
        const orgWsId = crypto.randomUUID();
        const credId = crypto.randomUUID();
        const { hash, salt } = hashPassword(demoPassword);

        withTransaction(db, () => {
          db.prepare(
            `INSERT INTO users (id, email, display_name, password_hash, password_salt, age_confirmed_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(userId, opts.email, opts.displayName, hash, salt, now, now, now);

          db.prepare(
            `INSERT INTO workspaces (id, name, slug, workspace_type, use_case, owner_user_id, created_at, updated_at)
             VALUES (?, ?, ?, 'personal', 'individual', ?, ?, ?)`
          ).run(personalWsId, `${opts.displayName.split(' ')[0]}'s Personal`, slugify(opts.displayName), userId, now, now);

          db.prepare(
            `INSERT INTO workspace_members (id, workspace_id, user_id, role, status, created_at, updated_at)
             VALUES (?, ?, ?, 'personal_owner', 'active', ?, ?)`
          ).run(crypto.randomUUID(), personalWsId, userId, now, now);

          ensureWorkspaceDefaults(db, {
            workspaceId: personalWsId,
            ownerUserId: userId,
            ownerEmail: opts.email,
            workspaceType: 'personal',
          });

          db.prepare(
            `INSERT INTO workspaces (id, name, slug, workspace_type, use_case, owner_user_id, created_at, updated_at)
             VALUES (?, ?, ?, 'organization', ?, ?, ?, ?)`
          ).run(orgWsId, opts.orgName, slugify(opts.orgName), opts.useCase, userId, now, now);

          db.prepare(
            `INSERT INTO workspace_members (id, workspace_id, user_id, role, status, created_at, updated_at)
             VALUES (?, ?, ?, 'workspace_owner', 'active', ?, ?)`
          ).run(crypto.randomUUID(), orgWsId, userId, now, now);

          ensureWorkspaceDefaults(db, {
            workspaceId: orgWsId,
            ownerUserId: userId,
            ownerEmail: opts.email,
            workspaceType: 'organization',
          });

          db.prepare(
            `INSERT INTO workspace_docs (id, workspace_id, title, content, created_by_user_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          ).run(
            crypto.randomUUID(),
            orgWsId,
            `${opts.orgName} Operating Runbook`,
            `Workspace runbook for ${opts.orgName}. All tool calls are scoped strictly to this tenant and write operations require explicit human approval.`,
            userId,
            now,
            now
          );

          const envelope = encryptSecret(opts.secretValue, {
            workspaceId: orgWsId,
            credentialId: credId,
            provider: opts.provider,
          });

          db.prepare(
            `INSERT INTO vault_credentials (
              id, workspace_id, owner_user_id, scope, provider, label, credential_type,
              masked_hint, ciphertext, iv, auth_tag, wrapped_dek, dek_iv, dek_auth_tag,
              key_version, status, created_at
            ) VALUES (?, ?, ?, 'shared_workspace', ?, ?, 'ai_api_key', ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
          ).run(
            credId,
            orgWsId,
            userId,
            opts.provider,
            opts.secretLabel,
            envelope.maskedHint,
            envelope.ciphertext,
            envelope.iv,
            envelope.authTag,
            envelope.wrappedDek,
            envelope.dekIv,
            envelope.dekAuthTag,
            envelope.keyVersion,
            now
          );

          recordAuditEvent(db, {
            workspaceId: orgWsId,
            actorUserId: userId,
            correlationId: req.correlationId ?? crypto.randomUUID(),
            action: 'sandbox.tenant_initialized',
            resourceType: 'workspace',
            resourceId: orgWsId,
            outcome: 'success',
            metadata: { orgName: opts.orgName },
            forbiddenSecrets: [opts.secretValue],
          });
        });

        return { id: userId, email: opts.email, display_name: opts.displayName };
      };

      const tenantA = ensureTenant({
        email: 'alice@northstar.test',
        displayName: 'Alice Mercer',
        orgName: 'Northstar Engineering',
        useCase: 'developer',
        provider: 'Google Gemini',
        secretLabel: 'Northstar Production Routing Key',
        secretValue: 'sandbox-key-northstar-A901',
      });

      const tenantB = ensureTenant({
        email: 'bob@meridian.test',
        displayName: 'Bob Lin',
        orgName: 'Meridian Design Co',
        useCase: 'designer',
        provider: 'Anthropic Claude',
        secretLabel: 'Meridian Studio Key',
        secretValue: 'sandbox-key-meridian-B442',
      });

      res.json({
        seeded: true,
        tenants: [
          { email: tenantA.email, displayName: tenantA.display_name, password: demoPassword },
          { email: tenantB.email, displayName: tenantB.display_name, password: demoPassword },
        ],
      });
    });
  }

  registerPlatformRoutes(app, db, {
    requireAuth,
    enforceWorkspaceTenant,
    mcpGateway,
    resolveCookieOrBearerForMcp: (req) => {
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const raw = authHeader.slice(7).trim();
        if (raw.startsWith('one_pat_')) {
          const pat = authenticatePatToken(raw);
          if (!pat) return null;
          if (!pat.scopes.includes('mcp:use') && !pat.scopes.includes('*')) return null;
          return {
            userId: pat.user_id,
            workspaceId: pat.workspace_id,
            tokenId: pat.id,
            clientName: pat.name,
          };
        }
      }
      const cookies = parseCookies(req.headers.cookie);
      const rawSession =
        (authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null) ??
        cookies[SESSION_COOKIE_NAME] ??
        null;
      if (!rawSession) return null;
      const tokenHash = hashToken(rawSession);
      const nowIso = new Date().toISOString();
      const s = db
        .prepare(
          `SELECT user_id, active_workspace_id, expires_at, revoked_at FROM user_sessions WHERE token_hash = ?`
        )
        .get(tokenHash) as
        | {
            user_id: string;
            active_workspace_id: string | null;
            expires_at: string;
            revoked_at: string | null;
          }
        | undefined;
      if (!s || s.revoked_at || s.expires_at <= nowIso) return null;
      const wsHeader = req.headers['x-one-workspace-id'];
      const workspaceId =
        typeof wsHeader === 'string' && wsHeader.trim() ? wsHeader.trim() : s.active_workspace_id;
      if (!workspaceId) return null;
      return {
        userId: s.user_id,
        workspaceId,
        tokenId: null,
        clientName: String(req.headers['x-one-client-name'] || 'one-session-mcp-client'),
      };
    },
  });

  registerEmergencyRoutes(app, db, {
    requireAuth,
    enforceWorkspaceTenant,
    mcpGateway,
  });

  // Centralized error handler (never leaks stack traces or secrets)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof TenantAccessError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    if (err instanceof BillingError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    if (err instanceof EgressBlockedError) {
      res.status(400).json({ error: err.message, code: err.code });
      return;
    }
    if (err instanceof FeatureDisabledError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    if (err instanceof EmergencyActionError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    console.error('Unhandled API error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Internal server error', code: 'INTERNAL_ERROR' });
  });

  return app;
}
