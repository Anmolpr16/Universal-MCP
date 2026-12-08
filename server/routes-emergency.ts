import crypto from 'node:crypto';
import type { Express, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import {
  addTrafficRestriction,
  assertOperatorAuthorized,
  bootstrapOperatorAccess,
  emergencyRevokeCredentialOrPat,
  EmergencyActionError,
  getOperatorStatus,
  releaseTrafficRestriction,
  restoreUserAccount,
  suspendUserAccount,
  togglePlatformKillSwitch,
  verifyOperatorAccess,
} from './emergency';
import type { McpGatewayManager } from './mcp-gateway';
import type { PlatformAuthenticatedRequest } from './routes-platform';
import { recordAuditEvent, resolveTenantContext } from './db';

export function registerEmergencyRoutes(
  app: Express,
  db: DatabaseSync,
  deps: {
    requireAuth: any;
    enforceWorkspaceTenant: any;
    mcpGateway: McpGatewayManager;
  }
): void {
  const { requireAuth, enforceWorkspaceTenant, mcpGateway } = deps;

  // Platform Operator Status
  app.get('/api/v1/operator/status', requireAuth, (req: PlatformAuthenticatedRequest, res: Response) => {
    const authUser = req.authUser!;
    const status = getOperatorStatus(db, authUser.id, authUser.sessionId);
    res.json(status);
  });

  // First-run operator bootstrap claim
  app.post('/api/v1/operator/bootstrap', requireAuth, (req: PlatformAuthenticatedRequest, res: Response) => {
    const authUser = req.authUser!;
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const correlationId = req.correlationId ?? crypto.randomUUID();

    const status = bootstrapOperatorAccess(db, {
      userId: authUser.id,
      email: authUser.email,
      sessionId: authUser.sessionId,
      authMethod: authUser.authMethod,
      passcode,
      correlationId,
    });
    res.status(201).json(status);
  });

  // Operator verification (interactive passcode challenge)
  app.post('/api/v1/operator/verify', requireAuth, (req: PlatformAuthenticatedRequest, res: Response) => {
    const authUser = req.authUser!;
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const correlationId = req.correlationId ?? crypto.randomUUID();

    const status = verifyOperatorAccess(db, {
      userId: authUser.id,
      email: authUser.email,
      sessionId: authUser.sessionId,
      authMethod: authUser.authMethod,
      passcode,
      correlationId,
    });
    res.json(status);
  });

  // Platform-Wide Emergency Actions (Require operator authorization)
  app.post(
    '/api/v1/operator/emergency/suspend-user',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const authUser = req.authUser!;
      const correlationId = req.correlationId ?? crypto.randomUUID();
      assertOperatorAuthorized(db, {
        userId: authUser.id,
        sessionId: authUser.sessionId,
        authMethod: authUser.authMethod,
        patId: authUser.patId,
        correlationId,
      });

      const targetUserId = typeof req.body?.targetUserId === 'string' ? req.body.targetUserId.trim() : '';
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
      if (!targetUserId) {
        res.status(400).json({ error: 'targetUserId is required.' });
        return;
      }

      const result = suspendUserAccount(db, mcpGateway, {
        actorUserId: authUser.id,
        targetUserId,
        reason,
        correlationId,
      });
      res.json(result);
    }
  );

  app.post(
    '/api/v1/operator/emergency/restore-user',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const authUser = req.authUser!;
      const correlationId = req.correlationId ?? crypto.randomUUID();
      assertOperatorAuthorized(db, {
        userId: authUser.id,
        sessionId: authUser.sessionId,
        authMethod: authUser.authMethod,
        patId: authUser.patId,
        correlationId,
      });

      const targetUserId = typeof req.body?.targetUserId === 'string' ? req.body.targetUserId.trim() : '';
      if (!targetUserId) {
        res.status(400).json({ error: 'targetUserId is required.' });
        return;
      }

      const result = restoreUserAccount(db, {
        actorUserId: authUser.id,
        targetUserId,
        correlationId,
      });
      res.json(result);
    }
  );

  app.post(
    '/api/v1/operator/emergency/revoke-credentials',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const authUser = req.authUser!;
      const correlationId = req.correlationId ?? crypto.randomUUID();
      assertOperatorAuthorized(db, {
        userId: authUser.id,
        sessionId: authUser.sessionId,
        authMethod: authUser.authMethod,
        patId: authUser.patId,
        correlationId,
      });

      const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : undefined;
      const credentialId = typeof req.body?.credentialId === 'string' ? req.body.credentialId.trim() : undefined;
      const apiKeyId = typeof req.body?.apiKeyId === 'string' ? req.body.apiKeyId.trim() : undefined;
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';

      const result = emergencyRevokeCredentialOrPat(db, mcpGateway, {
        actorUserId: authUser.id,
        workspaceId,
        credentialId,
        apiKeyId,
        reason,
        correlationId,
      });
      res.json(result);
    }
  );

  app.post(
    '/api/v1/operator/emergency/traffic-restrict',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const authUser = req.authUser!;
      const correlationId = req.correlationId ?? crypto.randomUUID();
      assertOperatorAuthorized(db, {
        userId: authUser.id,
        sessionId: authUser.sessionId,
        authMethod: authUser.authMethod,
        patId: authUser.patId,
        correlationId,
      });

      const targetType = req.body?.targetType === 'prefix' ? 'prefix' : 'ip';
      const targetValue = typeof req.body?.targetValue === 'string' ? req.body.targetValue.trim() : '';
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';

      const rule = addTrafficRestriction(db, {
        actorUserId: authUser.id,
        targetType,
        targetValue,
        reason,
        correlationId,
      });
      res.status(201).json({ rule });
    }
  );

  app.delete(
    '/api/v1/operator/emergency/traffic-restrict/:ruleId',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const authUser = req.authUser!;
      const correlationId = req.correlationId ?? crypto.randomUUID();
      assertOperatorAuthorized(db, {
        userId: authUser.id,
        sessionId: authUser.sessionId,
        authMethod: authUser.authMethod,
        patId: authUser.patId,
        correlationId,
      });

      const ruleId = String(req.params.ruleId || '');
      const result = releaseTrafficRestriction(db, {
        actorUserId: authUser.id,
        ruleId,
        correlationId,
      });
      res.json(result);
    }
  );

  app.post(
    '/api/v1/operator/emergency/toggle-flag',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const authUser = req.authUser!;
      const correlationId = req.correlationId ?? crypto.randomUUID();
      assertOperatorAuthorized(db, {
        userId: authUser.id,
        sessionId: authUser.sessionId,
        authMethod: authUser.authMethod,
        patId: authUser.patId,
        correlationId,
      });

      const flagKey = typeof req.body?.flagKey === 'string' ? req.body.flagKey.trim() : '';
      const enabled = Boolean(req.body?.enabled);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';

      const updated = togglePlatformKillSwitch(db, {
        actorUserId: authUser.id,
        flagKey,
        enabled,
        reason,
        correlationId,
      });
      res.json(updated);
    }
  );

  // Workspace-Scoped Emergency Actions (Require workspace admin / owner role)
  app.post(
    '/api/v1/workspaces/:workspaceId/emergency/revoke-vault',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'vault:rotate'
      );
      const credentialId = typeof req.body?.credentialId === 'string' ? req.body.credentialId.trim() : '';
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : 'Workspace vault emergency revoke';
      if (!credentialId) {
        res.status(400).json({ error: 'credentialId is required.' });
        return;
      }
      const result = emergencyRevokeCredentialOrPat(db, mcpGateway, {
        actorUserId: ctx.userId,
        workspaceId: ctx.workspaceId,
        credentialId,
        reason,
        correlationId: req.correlationId ?? crypto.randomUUID(),
      });
      res.json(result);
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/emergency/revoke-pat',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'api_keys:manage'
      );
      const apiKeyId = typeof req.body?.apiKeyId === 'string' ? req.body.apiKeyId.trim() : '';
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : 'Workspace PAT emergency revoke';
      if (!apiKeyId) {
        res.status(400).json({ error: 'apiKeyId is required.' });
        return;
      }
      const result = emergencyRevokeCredentialOrPat(db, mcpGateway, {
        actorUserId: ctx.userId,
        workspaceId: ctx.workspaceId,
        apiKeyId,
        reason,
        correlationId: req.correlationId ?? crypto.randomUUID(),
      });
      res.json(result);
    }
  );
}
