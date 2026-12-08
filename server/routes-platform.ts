import crypto from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { generateOpaqueToken } from './auth-crypto';
import {
  allocateWorkspaceSeat,
  BillingError,
  createCheckoutSession,
  PLAN_COMMERCIAL_TERMS,
  processVerifiedWebhook,
  releaseWorkspaceSeat,
  signWebhookPayload,
} from './billing';
import {
  CONNECTOR_MARKETPLACE,
  executeWorkspaceTool,
  getAuthorizedWorkspaceTools,
  type RiskLevel,
} from './connectors';
import { recordAuditEvent, type TenantContext, withTransaction } from './db';
import { validateOutboundUrl } from './egress-guard';
import {
  FeatureDisabledError,
  isFeatureEnabled,
  listFeatureFlagsForWorkspace,
} from './feature-flags';
import { type McpGatewayManager, probeRemoteMcpServer } from './mcp-gateway';
import {
  type ModelProviderId,
  runModelCompletion,
  SUPPORTED_MODEL_CATALOGUE,
} from './models';
import { type Permission } from './rbac';
import { buildOpenApiSpec, getMonitorSnapshot } from './telemetry';

export interface PlatformAuthenticatedRequest extends Request {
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

export type AuthMiddleware = (
  req: PlatformAuthenticatedRequest,
  res: Response,
  next: NextFunction
) => void;

export type TenantEnforcer = (
  req: PlatformAuthenticatedRequest,
  workspaceId: string,
  requiredPermission?: Permission
) => TenantContext;

const VALID_PROVIDERS: ReadonlyArray<ModelProviderId> = [
  'gemini',
  'openai',
  'anthropic',
  'custom_openai',
];

function verifyCredentialBelongsToWorkspace(
  db: DatabaseSync,
  workspaceId: string,
  userId: string,
  credentialId: string | null | undefined
): string | null {
  if (!credentialId) return null;
  const row = db
    .prepare(
      `SELECT id, owner_user_id, scope, status
       FROM vault_credentials WHERE id = ? AND workspace_id = ?`
    )
    .get(credentialId, workspaceId) as
    | { id: string; owner_user_id: string; scope: string; status: string }
    | undefined;
  if (!row || row.status !== 'active') {
    throw new Error('Selected Vault credential was not found or is revoked in this workspace.');
  }
  if (row.scope === 'personal' && row.owner_user_id !== userId) {
    throw new Error('Cannot attach another member personal credential.');
  }
  return row.id;
}

export function registerPlatformRoutes(
  app: Express,
  db: DatabaseSync,
  deps: {
    requireAuth: AuthMiddleware;
    enforceWorkspaceTenant: TenantEnforcer;
    mcpGateway: McpGatewayManager;
    resolveCookieOrBearerForMcp: (
      req: PlatformAuthenticatedRequest
    ) => { userId: string; workspaceId: string; tokenId: string | null; clientName: string } | null;
  }
): void {
  const { requireAuth, enforceWorkspaceTenant, mcpGateway, resolveCookieOrBearerForMcp } = deps;

  // =========================================================================
  // MARCO-POLIT Models & MARCO-POLIT Intelligence
  // =========================================================================
  app.get('/api/v1/models/catalogue', requireAuth, (_req, res) => {
    res.json({ catalogue: SUPPORTED_MODEL_CATALOGUE });
  });

  app.get(
    '/api/v1/workspaces/:workspaceId/models',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'models:read'
      );

      const models = db
        .prepare(
          `SELECT m.id, m.workspace_id AS workspaceId, m.provider, m.model_id AS modelId,
                  m.display_name AS displayName, m.credential_id AS credentialId,
                  vc.label AS credentialLabel, vc.masked_hint AS credentialHint,
                  m.endpoint_url AS endpointUrl, m.system_instruction AS systemInstruction,
                  m.is_default AS isDefault, m.status, m.created_at AS createdAt, m.updated_at AS updatedAt
           FROM model_configs m
           LEFT JOIN vault_credentials vc ON vc.id = m.credential_id AND vc.workspace_id = m.workspace_id
           WHERE m.workspace_id = ?
           ORDER BY m.is_default DESC, m.created_at DESC`
        )
        .all(ctx.workspaceId) as Array<Record<string, unknown>>;

      res.json({
        models: models.map((m) => ({
          ...m,
          isDefault: Boolean(m.isDefault),
        })),
      });
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/models',
    requireAuth,
    async (req: PlatformAuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = enforceWorkspaceTenant(
          req,
          String(req.params.workspaceId || ''),
          'models:write'
        );

        const provider = req.body?.provider as ModelProviderId;
        const modelId = typeof req.body?.modelId === 'string' ? req.body.modelId.trim() : '';
        const displayName =
          typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
        const credentialId =
          typeof req.body?.credentialId === 'string' && req.body.credentialId.trim()
            ? req.body.credentialId.trim()
            : null;
        const endpointUrl =
          typeof req.body?.endpointUrl === 'string' && req.body.endpointUrl.trim()
            ? req.body.endpointUrl.trim()
            : null;
        const systemInstruction =
          typeof req.body?.systemInstruction === 'string'
            ? req.body.systemInstruction.trim().slice(0, 2000)
            : '';
        const isDefault = Boolean(req.body?.isDefault);

        if (!VALID_PROVIDERS.includes(provider)) {
          res.status(400).json({ error: 'Unsupported model provider.' });
          return;
        }
        if (modelId.length < 2 || modelId.length > 80 || displayName.length < 2 || displayName.length > 80) {
          res.status(400).json({ error: 'Model ID and display name must be 2–80 characters.' });
          return;
        }

        if (provider === 'custom_openai') {
          if (!endpointUrl) {
            res.status(400).json({ error: 'Custom OpenAI-compatible provider requires an HTTPS endpoint URL.' });
            return;
          }
          await validateOutboundUrl(endpointUrl);
        }

        let verifiedCredId: string | null = null;
        try {
          verifiedCredId = verifyCredentialBelongsToWorkspace(
            db,
            ctx.workspaceId,
            ctx.userId,
            credentialId
          );
        } catch (err) {
          res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid credential.' });
          return;
        }

        const id = crypto.randomUUID();
        const now = new Date().toISOString();

        withTransaction(db, () => {
          if (isDefault) {
            db.prepare(`UPDATE model_configs SET is_default = 0 WHERE workspace_id = ?`).run(
              ctx.workspaceId
            );
          }

          db.prepare(
            `INSERT INTO model_configs (
              id, workspace_id, provider, model_id, display_name, credential_id,
              endpoint_url, system_instruction, is_default, status, created_by_user_id, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`
          ).run(
            id,
            ctx.workspaceId,
            provider,
            modelId,
            displayName,
            verifiedCredId,
            endpointUrl,
            systemInstruction,
            isDefault ? 1 : 0,
            ctx.userId,
            now,
            now
          );

          recordAuditEvent(db, {
            workspaceId: ctx.workspaceId,
            actorUserId: ctx.userId,
            correlationId: req.correlationId ?? crypto.randomUUID(),
            action: 'models.config_created',
            resourceType: 'model_config',
            resourceId: id,
            outcome: 'success',
            metadata: { provider, modelId, isDefault },
          });
        });

        res.status(201).json({
          model: {
            id,
            workspaceId: ctx.workspaceId,
            provider,
            modelId,
            displayName,
            credentialId: verifiedCredId,
            endpointUrl,
            systemInstruction,
            isDefault,
            status: 'active',
            createdAt: now,
            updatedAt: now,
          },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.delete(
    '/api/v1/workspaces/:workspaceId/models/:modelConfigId',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'models:write'
      );
      const modelConfigId = String(req.params.modelConfigId || '');
      const result = db
        .prepare(`DELETE FROM model_configs WHERE id = ? AND workspace_id = ?`)
        .run(modelConfigId, ctx.workspaceId);

      if (result.changes === 0) {
        res.status(404).json({ error: 'Model configuration not found in this workspace.' });
        return;
      }

      recordAuditEvent(db, {
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.userId,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'models.config_deleted',
        resourceType: 'model_config',
        resourceId: modelConfigId,
        outcome: 'success',
      });

      res.json({ deleted: true });
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/intelligence/run',
    requireAuth,
    async (req: PlatformAuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = enforceWorkspaceTenant(
          req,
          String(req.params.workspaceId || ''),
          'models:run'
        );

        const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
        if (prompt.length < 1 || prompt.length > 12000) {
          res.status(400).json({ error: 'Prompt must be between 1 and 12,000 characters.' });
          return;
        }

        const requestedConfigId =
          typeof req.body?.modelConfigId === 'string' && req.body.modelConfigId.trim()
            ? req.body.modelConfigId.trim()
            : null;

        let provider: ModelProviderId = 'gemini';
        let modelId = 'gemini-4-hydrogen';
        let credentialId: string | null = null;
        let endpointUrl: string | null = null;
        let systemInstruction =
          typeof req.body?.systemInstruction === 'string' ? req.body.systemInstruction.trim() : '';

        if (requestedConfigId) {
          const cfg = db
            .prepare(
              `SELECT provider, model_id, credential_id, endpoint_url, system_instruction, status
               FROM model_configs WHERE id = ? AND workspace_id = ?`
            )
            .get(requestedConfigId, ctx.workspaceId) as
            | {
                provider: ModelProviderId;
                model_id: string;
                credential_id: string | null;
                endpoint_url: string | null;
                system_instruction: string;
                status: string;
              }
            | undefined;

          if (!cfg || cfg.status !== 'active') {
            res.status(404).json({ error: 'Selected model configuration was not found in this workspace.' });
            return;
          }
          provider = cfg.provider;
          modelId = cfg.model_id;
          credentialId = cfg.credential_id;
          endpointUrl = cfg.endpoint_url;
          if (!systemInstruction && cfg.system_instruction) {
            systemInstruction = cfg.system_instruction;
          }
        } else {
          const defaultCfg = db
            .prepare(
              `SELECT provider, model_id, credential_id, endpoint_url, system_instruction
               FROM model_configs WHERE workspace_id = ? AND is_default = 1 AND status = 'active' LIMIT 1`
            )
            .get(ctx.workspaceId) as
            | {
                provider: ModelProviderId;
                model_id: string;
                credential_id: string | null;
                endpoint_url: string | null;
                system_instruction: string;
              }
            | undefined;
          if (defaultCfg) {
            provider = defaultCfg.provider;
            modelId = defaultCfg.model_id;
            credentialId = defaultCfg.credential_id;
            endpointUrl = defaultCfg.endpoint_url;
            if (!systemInstruction && defaultCfg.system_instruction) {
              systemInstruction = defaultCfg.system_instruction;
            }
          }
        }

        const authorizedTools = getAuthorizedWorkspaceTools(db, ctx.workspaceId)
          .filter((t) => t.enabled)
          .map((t) => `${t.name} (${t.riskLevel})`);

        const enrichedSystem = [
          systemInstruction ||
            'You are MARCO-POLIT Intelligence, the workspace execution planner for MARCO-POLIT.',
          `Active workspace: ${ctx.workspaceName} (${ctx.workspaceType}).`,
          authorizedTools.length > 0
            ? `Enabled workspace tools: ${authorizedTools.join(', ')}. Never ask for or output secret keys.`
            : 'No tools are currently enabled in this workspace.',
        ].join(' ');

        let completion: { text: string; provider: ModelProviderId; modelId: string; latencyMs: number };
        try {
          completion = await runModelCompletion(db, {
            workspaceId: ctx.workspaceId,
            userId: ctx.userId,
            provider,
            modelId,
            credentialId,
            endpointUrl,
            systemInstruction: enrichedSystem,
            prompt,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Model completion failed';
          recordAuditEvent(db, {
            workspaceId: ctx.workspaceId,
            actorUserId: ctx.userId,
            correlationId: req.correlationId ?? crypto.randomUUID(),
            action: 'intelligence.run_failed',
            resourceType: 'model',
            resourceId: modelId,
            outcome: 'failure',
            metadata: { provider, reason: msg.slice(0, 180) },
          });
          res.status(502).json({ error: msg });
          return;
        }

        let toolResult: unknown = null;
        const executeToolName =
          typeof req.body?.executeToolName === 'string' && req.body.executeToolName.trim()
            ? req.body.executeToolName.trim()
            : null;

        if (executeToolName) {
          const toolInput =
            req.body?.executeToolInput && typeof req.body.executeToolInput === 'object'
              ? (req.body.executeToolInput as Record<string, unknown>)
              : {};
          toolResult = await executeWorkspaceTool(db, {
            userId: ctx.userId,
            workspaceId: ctx.workspaceId,
            toolName: executeToolName,
            input: toolInput,
            source: 'intelligence',
            correlationId: req.correlationId ?? crypto.randomUUID(),
          });
        }

        const now = new Date().toISOString();
        withTransaction(db, () => {
          db.prepare(
            `INSERT INTO usage_events (id, workspace_id, user_id, event_type, units, metadata_json, created_at)
             VALUES (?, ?, ?, 'model_call', 1, ?, ?)`
          ).run(
            crypto.randomUUID(),
            ctx.workspaceId,
            ctx.userId,
            JSON.stringify({ provider: completion.provider, modelId: completion.modelId }),
            now
          );

          recordAuditEvent(db, {
            workspaceId: ctx.workspaceId,
            actorUserId: ctx.userId,
            correlationId: req.correlationId ?? crypto.randomUUID(),
            action: 'intelligence.completed',
            resourceType: 'model',
            resourceId: completion.modelId,
            outcome: 'success',
            metadata: {
              provider: completion.provider,
              latencyMs: completion.latencyMs,
              toolInvoked: executeToolName ?? 'none',
            },
          });
        });

        res.json({
          completion,
          toolResult,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // =========================================================================
  // MARCO-POLIT Marketplace, MARCO-POLIT Connect, Workspace Docs & MARCO-POLIT Tools + Approvals
  // =========================================================================
  app.get(
    '/api/v1/workspaces/:workspaceId/marketplace',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'integrations:read'
      );

      const connectedRows = db
        .prepare(
          `SELECT ca.connector_key AS connectorKey, ca.status, ca.credential_id AS credentialId,
                  vc.masked_hint AS credentialHint, ca.updated_at AS updatedAt
           FROM connected_apps ca
           LEFT JOIN vault_credentials vc ON vc.id = ca.credential_id AND vc.workspace_id = ca.workspace_id
           WHERE ca.workspace_id = ?`
        )
        .all(ctx.workspaceId) as Array<{
        connectorKey: string;
        status: string;
        credentialId: string | null;
        credentialHint: string | null;
        updatedAt: string;
      }>;

      const byKey = new Map(connectedRows.map((r) => [r.connectorKey, r]));

      const items = CONNECTOR_MARKETPLACE.map((item) => {
        const state = byKey.get(item.connectorKey);
        const killSwitchDisabled =
          item.supportTier === 'official' || item.supportTier === 'oauth_configurable'
            ? !isFeatureEnabled(db, `connector.${item.connectorKey}.enabled`, ctx.workspaceId)
            : false;
        return {
          ...item,
          killSwitchDisabled,
          connectionStatus: state?.status ?? 'disconnected',
          credentialId: state?.credentialId ?? null,
          credentialHint: state?.credentialHint ?? null,
          updatedAt: state?.updatedAt ?? null,
        };
      });

      res.json({ marketplace: items });
    }
  );

  app.get(
    '/api/v1/workspaces/:workspaceId/connectors',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'integrations:read'
      );

      const connectors = db
        .prepare(
          `SELECT ca.id, ca.workspace_id AS workspaceId, ca.connector_key AS connectorKey,
                  ca.display_name AS displayName, ca.support_tier AS supportTier,
                  ca.auth_mode AS authMode, ca.credential_id AS credentialId,
                  vc.label AS credentialLabel, vc.masked_hint AS credentialHint,
                  ca.status, ca.created_at AS createdAt, ca.updated_at AS updatedAt
           FROM connected_apps ca
           LEFT JOIN vault_credentials vc ON vc.id = ca.credential_id AND vc.workspace_id = ca.workspace_id
           WHERE ca.workspace_id = ?
           ORDER BY ca.created_at ASC`
        )
        .all(ctx.workspaceId);

      res.json({ connectors });
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/connectors',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'integrations:manage'
      );

      const connectorKey =
        typeof req.body?.connectorKey === 'string' ? req.body.connectorKey.trim() : '';
      const credentialId =
        typeof req.body?.credentialId === 'string' && req.body.credentialId.trim()
          ? req.body.credentialId.trim()
          : null;

      const def = CONNECTOR_MARKETPLACE.find((c) => c.connectorKey === connectorKey);
      if (!def) {
        res.status(404).json({ error: 'Unknown connector key in MARCO-POLIT Marketplace.' });
        return;
      }
      if (def.supportTier === 'unavailable') {
        res.status(400).json({
          error: `${def.name} is intentionally unavailable in the cloud multi-tenant runtime.`,
        });
        return;
      }
      if (def.supportTier === 'community' || def.supportTier === 'experimental') {
        res.status(400).json({
          error: `${def.name} is a ${def.supportTier} specification; register its endpoint explicitly inside Custom Connector Studio.`,
        });
        return;
      }
      if (!isFeatureEnabled(db, `connector.${def.connectorKey}.enabled`, ctx.workspaceId)) {
        res.status(503).json({
          error: `${def.name} is currently disabled by platform safety controls.`,
          code: 'CONNECTOR_DISABLED',
        });
        return;
      }

      if ((def.authMode === 'vault_token' || def.authMode === 'oauth') && def.connectorKey !== 'http_webhook' && !credentialId) {
        res.status(400).json({
          error: `${def.name} requires selecting a Vault credential or OAuth token from this workspace.`,
        });
        return;
      }

      let verifiedCredId: string | null = null;
      try {
        verifiedCredId = verifyCredentialBelongsToWorkspace(
          db,
          ctx.workspaceId,
          ctx.userId,
          credentialId
        );
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid credential.' });
        return;
      }

      const existing = db
        .prepare(`SELECT id FROM connected_apps WHERE workspace_id = ? AND connector_key = ?`)
        .get(ctx.workspaceId, def.connectorKey) as { id: string } | undefined;

      if (!existing) {
        const subPlan = db
          .prepare(
            `SELECT p.max_connected_apps AS maxApps
             FROM subscriptions s JOIN plans p ON p.code = s.plan_code
             WHERE s.workspace_id = ?`
          )
          .get(ctx.workspaceId) as { maxApps: number } | undefined;
        const activeCount = db
          .prepare(
            `SELECT COUNT(*) AS count FROM connected_apps WHERE workspace_id = ? AND status = 'connected'`
          )
          .get(ctx.workspaceId) as { count: number };
        if (subPlan && activeCount.count >= subPlan.maxApps) {
          res.status(409).json({
            error: `Plan limit of ${subPlan.maxApps} connected apps reached. Upgrade plan to connect more.`,
          });
          return;
        }
      }

      const now = new Date().toISOString();
      const recordId = existing?.id ?? crypto.randomUUID();

      withTransaction(db, () => {
        if (existing) {
          db.prepare(
            `UPDATE connected_apps
             SET credential_id = ?, status = 'connected', updated_at = ?
             WHERE id = ? AND workspace_id = ?`
          ).run(verifiedCredId, now, existing.id, ctx.workspaceId);
        } else {
          db.prepare(
            `INSERT INTO connected_apps (
              id, workspace_id, connector_key, display_name, support_tier, auth_mode,
              credential_id, config_json, status, connected_by_user_id, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, '{}', 'connected', ?, ?, ?)`
          ).run(
            recordId,
            ctx.workspaceId,
            def.connectorKey,
            def.name,
            def.supportTier,
            def.authMode,
            verifiedCredId,
            ctx.userId,
            now,
            now
          );
        }

        recordAuditEvent(db, {
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.userId,
          correlationId: req.correlationId ?? crypto.randomUUID(),
          action: 'connector.connected',
          resourceType: 'connected_app',
          resourceId: recordId,
          outcome: 'success',
          metadata: { connectorKey: def.connectorKey, authMode: def.authMode },
        });
      });

      res.status(existing ? 200 : 201).json({
        connector: {
          id: recordId,
          workspaceId: ctx.workspaceId,
          connectorKey: def.connectorKey,
          displayName: def.name,
          supportTier: def.supportTier,
          authMode: def.authMode,
          credentialId: verifiedCredId,
          status: 'connected',
          updatedAt: now,
        },
      });
    }
  );

  app.delete(
    '/api/v1/workspaces/:workspaceId/connectors/:connectorKey',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'integrations:manage'
      );
      const connectorKey = String(req.params.connectorKey || '');
      const now = new Date().toISOString();

      const resDb = db
        .prepare(
          `UPDATE connected_apps SET status = 'disconnected', credential_id = NULL, updated_at = ?
           WHERE workspace_id = ? AND connector_key = ?`
        )
        .run(now, ctx.workspaceId, connectorKey);

      if (resDb.changes === 0) {
        res.status(404).json({ error: 'Connector is not configured in this workspace.' });
        return;
      }

      recordAuditEvent(db, {
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.userId,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'connector.disconnected',
        resourceType: 'connected_app',
        resourceId: connectorKey,
        outcome: 'success',
      });

      res.json({ disconnected: true, connectorKey });
    }
  );

  // Workspace Docs (MARCO-POLIT Workspace Knowledge)
  app.get(
    '/api/v1/workspaces/:workspaceId/docs',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'integrations:read'
      );
      const docs = db
        .prepare(
          `SELECT id, workspace_id AS workspaceId, title, content, created_by_user_id AS createdByUserId,
                  created_at AS createdAt, updated_at AS updatedAt
           FROM workspace_docs WHERE workspace_id = ? ORDER BY updated_at DESC`
        )
        .all(ctx.workspaceId);
      res.json({ docs });
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/docs',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'tools:execute'
      );
      const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
      if (title.length < 1 || title.length > 160 || content.length < 1 || content.length > 32000) {
        res.status(400).json({ error: 'Title (1–160 chars) and content (1–32,000 chars) are required.' });
        return;
      }
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO workspace_docs (id, workspace_id, title, content, created_by_user_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(id, ctx.workspaceId, title, content, ctx.userId, now, now);

      recordAuditEvent(db, {
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.userId,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'docs.created',
        resourceType: 'workspace_doc',
        resourceId: id,
        outcome: 'success',
        metadata: { title },
      });

      res.status(201).json({
        doc: {
          id,
          workspaceId: ctx.workspaceId,
          title,
          content,
          createdByUserId: ctx.userId,
          createdAt: now,
          updatedAt: now,
        },
      });
    }
  );

  app.delete(
    '/api/v1/workspaces/:workspaceId/docs/:docId',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'tools:approve'
      );
      const docId = String(req.params.docId || '');
      const result = db
        .prepare(`DELETE FROM workspace_docs WHERE id = ? AND workspace_id = ?`)
        .run(docId, ctx.workspaceId);
      if (result.changes === 0) {
        res.status(404).json({ error: 'Document not found in this workspace.' });
        return;
      }
      res.json({ deleted: true });
    }
  );

  // Authorized Tools, Permissions, Execution & Approvals
  app.get(
    '/api/v1/workspaces/:workspaceId/tools',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'integrations:read'
      );
      const tools = getAuthorizedWorkspaceTools(db, ctx.workspaceId);
      res.json({ tools });
    }
  );

  app.patch(
    '/api/v1/workspaces/:workspaceId/tools/:toolName/permissions',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'integrations:manage'
      );
      const toolName = String(req.params.toolName || '');
      const enabled = req.body?.enabled !== undefined ? Boolean(req.body.enabled) : true;
      const requireApproval =
        req.body?.requireApproval !== undefined ? Boolean(req.body.requireApproval) : false;

      const tools = getAuthorizedWorkspaceTools(db, ctx.workspaceId);
      const targetTool = tools.find((t) => t.name === toolName);
      if (!targetTool) {
        res.status(404).json({ error: `Tool '${toolName}' is not active in this workspace.` });
        return;
      }

      const policy = db
        .prepare(`SELECT require_approval_for_writes FROM workspace_policies WHERE workspace_id = ?`)
        .get(ctx.workspaceId) as { require_approval_for_writes: number } | undefined;

      const effectiveApproval =
        targetTool.riskLevel === 'consequential' && (policy?.require_approval_for_writes ?? 1) === 1
          ? true
          : requireApproval;

      const now = new Date().toISOString();
      withTransaction(db, () => {
        db.prepare(
          `INSERT INTO tool_permissions (id, workspace_id, tool_name, enabled, require_approval, updated_by_user_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (workspace_id, tool_name) DO UPDATE SET
             enabled = excluded.enabled,
             require_approval = excluded.require_approval,
             updated_by_user_id = excluded.updated_by_user_id,
             updated_at = excluded.updated_at`
        ).run(
          crypto.randomUUID(),
          ctx.workspaceId,
          toolName,
          enabled ? 1 : 0,
          effectiveApproval ? 1 : 0,
          ctx.userId,
          now
        );

        recordAuditEvent(db, {
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.userId,
          correlationId: req.correlationId ?? crypto.randomUUID(),
          action: 'tool.permissions_updated',
          resourceType: 'tool_permission',
          resourceId: toolName,
          outcome: 'success',
          metadata: { enabled, requireApproval: effectiveApproval },
        });
      });

      res.json({ updated: true, toolName, enabled, requireApproval: effectiveApproval });
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/tools/execute',
    requireAuth,
    async (req: PlatformAuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = enforceWorkspaceTenant(
          req,
          String(req.params.workspaceId || ''),
          'tools:execute'
        );
        const toolName = typeof req.body?.toolName === 'string' ? req.body.toolName.trim() : '';
        const input =
          req.body?.input && typeof req.body.input === 'object'
            ? (req.body.input as Record<string, unknown>)
            : {};
        const approvedByApprovalId =
          typeof req.body?.approvedByApprovalId === 'string'
            ? req.body.approvedByApprovalId.trim()
            : undefined;

        if (!toolName) {
          res.status(400).json({ error: 'toolName is required.' });
          return;
        }

        const result = await executeWorkspaceTool(db, {
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
          toolName,
          input,
          source: 'console',
          correlationId: req.correlationId ?? crypto.randomUUID(),
          approvedByApprovalId,
        });

        res.status(result.status === 'pending_approval' ? 202 : 200).json(result);
      } catch (err) {
        if (err instanceof Error && !('statusCode' in err)) {
          res.status(400).json({ error: err.message });
          return;
        }
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/workspaces/:workspaceId/approvals',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'tools:execute'
      );
      const approvals = db
        .prepare(
          `SELECT a.id, a.workspace_id AS workspaceId, a.requested_by_user_id AS requestedByUserId,
                  req_u.display_name AS requestedByName,
                  a.tool_name AS toolName, a.input_json AS inputJson, a.risk_level AS riskLevel,
                  a.status, a.decided_by_user_id AS decidedByUserId, dec_u.display_name AS decidedByName,
                  a.decided_at AS decidedAt, a.created_at AS createdAt
           FROM tool_approvals a
           JOIN users req_u ON req_u.id = a.requested_by_user_id
           LEFT JOIN users dec_u ON dec_u.id = a.decided_by_user_id
           WHERE a.workspace_id = ?
           ORDER BY a.created_at DESC
           LIMIT 50`
        )
        .all(ctx.workspaceId) as Array<Record<string, unknown>>;

      res.json({
        approvals: approvals.map((a) => ({
          ...a,
          input: (() => {
            try {
              return JSON.parse(String(a.inputJson ?? '{}'));
            } catch {
              return {};
            }
          })(),
        })),
      });
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/approvals/:approvalId/decide',
    requireAuth,
    async (req: PlatformAuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = enforceWorkspaceTenant(
          req,
          String(req.params.workspaceId || ''),
          'tools:approve'
        );
        const approvalId = String(req.params.approvalId || '');
        const decision = req.body?.decision === 'approve' ? 'approve' : req.body?.decision === 'reject' ? 'reject' : null;
        if (!decision) {
          res.status(400).json({ error: "decision must be 'approve' or 'reject'." });
          return;
        }

        const existing = db
          .prepare(
            `SELECT id, tool_name, input_json, status FROM tool_approvals
             WHERE id = ? AND workspace_id = ?`
          )
          .get(approvalId, ctx.workspaceId) as
          | { id: string; tool_name: string; input_json: string; status: string }
          | undefined;

        if (!existing || existing.status !== 'pending') {
          res.status(404).json({ error: 'Pending approval request not found in this workspace.' });
          return;
        }

        const now = new Date().toISOString();
        if (decision === 'reject') {
          withTransaction(db, () => {
            db.prepare(
              `UPDATE tool_approvals SET status = 'rejected', decided_by_user_id = ?, decided_at = ?
               WHERE id = ? AND workspace_id = ?`
            ).run(ctx.userId, now, existing.id, ctx.workspaceId);

            recordAuditEvent(db, {
              workspaceId: ctx.workspaceId,
              actorUserId: ctx.userId,
              correlationId: req.correlationId ?? crypto.randomUUID(),
              action: 'tool.approval_rejected',
              resourceType: 'tool_approval',
              resourceId: existing.id,
              outcome: 'success',
              metadata: { toolName: existing.tool_name },
            });
          });
          res.json({ status: 'rejected', approvalId: existing.id });
          return;
        }

        withTransaction(db, () => {
          db.prepare(
            `UPDATE tool_approvals SET status = 'approved', decided_by_user_id = ?, decided_at = ?
             WHERE id = ? AND workspace_id = ?`
          ).run(ctx.userId, now, existing.id, ctx.workspaceId);

          recordAuditEvent(db, {
            workspaceId: ctx.workspaceId,
            actorUserId: ctx.userId,
            correlationId: req.correlationId ?? crypto.randomUUID(),
            action: 'tool.approval_granted',
            resourceType: 'tool_approval',
            resourceId: existing.id,
            outcome: 'success',
            metadata: { toolName: existing.tool_name },
          });
        });

        const parsedInput = JSON.parse(existing.input_json) as Record<string, unknown>;
        const execution = await executeWorkspaceTool(db, {
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
          toolName: existing.tool_name,
          input: parsedInput,
          source: 'console',
          correlationId: req.correlationId ?? crypto.randomUUID(),
          approvedByApprovalId: existing.id,
        });

        res.json({ status: 'executed', approvalId: existing.id, execution });
      } catch (err) {
        if (err instanceof Error && !('statusCode' in err)) {
          res.status(400).json({ error: err.message });
          return;
        }
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/workspaces/:workspaceId/executions',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'tools:execute'
      );
      const executions = db
        .prepare(
          `SELECT e.id, e.workspace_id AS workspaceId, e.actor_user_id AS actorUserId,
                  u.display_name AS actorName, e.correlation_id AS correlationId,
                  e.source, e.tool_name AS toolName, e.risk_level AS riskLevel,
                  e.approval_id AS approvalId, e.status, e.duration_ms AS durationMs,
                  e.output_preview AS outputPreview, e.error_message AS errorMessage,
                  e.created_at AS createdAt
           FROM tool_executions e
           LEFT JOIN users u ON u.id = e.actor_user_id
           WHERE e.workspace_id = ?
           ORDER BY e.created_at DESC
           LIMIT 60`
        )
        .all(ctx.workspaceId);
      res.json({ executions });
    }
  );

  // MARCO-POLIT Studio (Custom Connectors)
  app.get(
    '/api/v1/workspaces/:workspaceId/custom-tools',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'integrations:read'
      );
      const customTools = db
        .prepare(
          `SELECT ct.id, ct.workspace_id AS workspaceId, ct.name, ct.description,
                  ct.http_method AS httpMethod, ct.endpoint_url AS endpointUrl,
                  ct.credential_id AS credentialId, vc.masked_hint AS credentialHint,
                  ct.input_schema_json AS inputSchemaJson, ct.risk_level AS riskLevel,
                  ct.created_at AS createdAt
           FROM custom_tools ct
           LEFT JOIN vault_credentials vc ON vc.id = ct.credential_id AND vc.workspace_id = ct.workspace_id
           WHERE ct.workspace_id = ?
           ORDER BY ct.created_at DESC`
        )
        .all(ctx.workspaceId);
      res.json({ customTools });
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/custom-tools',
    requireAuth,
    async (req: PlatformAuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = enforceWorkspaceTenant(
          req,
          String(req.params.workspaceId || ''),
          'integrations:manage'
        );

        if (!isFeatureEnabled(db, 'feature.custom_studio.enabled', ctx.workspaceId)) {
          throw new FeatureDisabledError(
            'Custom Connector Studio is temporarily disabled by platform feature controls.',
            'STUDIO_DISABLED'
          );
        }

        const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        const description =
          typeof req.body?.description === 'string' ? req.body.description.trim() : '';
        const httpMethod = String(req.body?.httpMethod || 'GET').toUpperCase();
        const endpointUrl =
          typeof req.body?.endpointUrl === 'string' ? req.body.endpointUrl.trim() : '';
        const riskLevel: RiskLevel =
          req.body?.riskLevel === 'consequential' ? 'consequential' : 'read_only';
        const credentialId =
          typeof req.body?.credentialId === 'string' && req.body.credentialId.trim()
            ? req.body.credentialId.trim()
            : null;
        const inputSchema =
          req.body?.inputSchema && typeof req.body.inputSchema === 'object'
            ? req.body.inputSchema
            : { type: 'object', properties: {} };

        if (!/^[a-z0-9_.-]{3,50}$/.test(name)) {
          res.status(400).json({
            error: 'Custom tool name must be 3–50 lowercase alphanumeric, dot, underscore, or hyphen characters.',
          });
          return;
        }
        if (description.length < 4 || description.length > 240) {
          res.status(400).json({ error: 'Description must be 4–240 characters.' });
          return;
        }
        if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(httpMethod)) {
          res.status(400).json({ error: 'Unsupported HTTP method.' });
          return;
        }

        const policy = db
          .prepare(`SELECT allow_custom_egress FROM workspace_policies WHERE workspace_id = ?`)
          .get(ctx.workspaceId) as { allow_custom_egress: number } | undefined;
        if (policy && policy.allow_custom_egress === 0) {
          res.status(403).json({
            error: 'Custom outbound endpoints are disabled by workspace administrator policy.',
          });
          return;
        }

        await validateOutboundUrl(endpointUrl);

        let verifiedCredId: string | null = null;
        try {
          verifiedCredId = verifyCredentialBelongsToWorkspace(
            db,
            ctx.workspaceId,
            ctx.userId,
            credentialId
          );
        } catch (err) {
          res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid credential.' });
          return;
        }

        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO custom_tools (
            id, workspace_id, name, description, http_method, endpoint_url,
            credential_id, input_schema_json, risk_level, created_by_user_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          ctx.workspaceId,
          name,
          description,
          httpMethod,
          endpointUrl,
          verifiedCredId,
          JSON.stringify(inputSchema),
          riskLevel,
          ctx.userId,
          now
        );

        recordAuditEvent(db, {
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.userId,
          correlationId: req.correlationId ?? crypto.randomUUID(),
          action: 'studio.custom_tool_created',
          resourceType: 'custom_tool',
          resourceId: id,
          outcome: 'success',
          metadata: { name, httpMethod, riskLevel },
        });

        res.status(201).json({
          customTool: {
            id,
            workspaceId: ctx.workspaceId,
            name,
            description,
            httpMethod,
            endpointUrl,
            credentialId: verifiedCredId,
            inputSchemaJson: JSON.stringify(inputSchema),
            riskLevel,
            createdAt: now,
          },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.delete(
    '/api/v1/workspaces/:workspaceId/custom-tools/:customToolId',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'integrations:manage'
      );
      const result = db
        .prepare(`DELETE FROM custom_tools WHERE id = ? AND workspace_id = ?`)
        .run(String(req.params.customToolId || ''), ctx.workspaceId);
      if (result.changes === 0) {
        res.status(404).json({ error: 'Custom tool not found.' });
        return;
      }
      res.json({ deleted: true });
    }
  );

  // =========================================================================
  // MARCO-POLIT Flow (Workflows & Idempotent Execution)
  // =========================================================================
  app.get(
    '/api/v1/workspaces/:workspaceId/workflows',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'workflows:read'
      );
      const rows = db
        .prepare(
          `SELECT id, workspace_id AS workspaceId, name, description, steps_json AS stepsJson,
                  status, created_at AS createdAt, updated_at AS updatedAt
           FROM workflow_definitions WHERE workspace_id = ? ORDER BY created_at DESC`
        )
        .all(ctx.workspaceId) as Array<Record<string, unknown>>;

      res.json({
        workflows: rows.map((r) => ({
          ...r,
          steps: (() => {
            try {
              return JSON.parse(String(r.stepsJson ?? '[]'));
            } catch {
              return [];
            }
          })(),
        })),
      });
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/workflows',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'workflows:manage'
      );
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const description =
        typeof req.body?.description === 'string' ? req.body.description.trim() : '';
      const rawSteps = Array.isArray(req.body?.steps) ? req.body.steps : [];

      if (name.length < 2 || name.length > 100) {
        res.status(400).json({ error: 'Workflow name must be 2–100 characters.' });
        return;
      }
      if (rawSteps.length < 1 || rawSteps.length > 10) {
        res.status(400).json({ error: 'Workflows must contain between 1 and 10 steps.' });
        return;
      }

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const normalizedSteps = rawSteps.map((s: Record<string, unknown>, idx: number) => ({
        id: typeof s.id === 'string' ? s.id : `step-${idx + 1}`,
        type: s.type === 'model' ? 'model' : 'tool',
        label: typeof s.label === 'string' ? s.label.trim().slice(0, 80) : `Step ${idx + 1}`,
        toolName: typeof s.toolName === 'string' ? s.toolName.trim() : undefined,
        input: s.input && typeof s.input === 'object' ? s.input : {},
        prompt: typeof s.prompt === 'string' ? s.prompt : undefined,
        modelConfigId: typeof s.modelConfigId === 'string' ? s.modelConfigId : undefined,
      }));

      db.prepare(
        `INSERT INTO workflow_definitions (id, workspace_id, name, description, steps_json, status, created_by_user_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`
      ).run(
        id,
        ctx.workspaceId,
        name,
        description,
        JSON.stringify(normalizedSteps),
        ctx.userId,
        now,
        now
      );

      recordAuditEvent(db, {
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.userId,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'workflow.created',
        resourceType: 'workflow',
        resourceId: id,
        outcome: 'success',
        metadata: { name, stepCount: normalizedSteps.length },
      });

      res.status(201).json({
        workflow: {
          id,
          workspaceId: ctx.workspaceId,
          name,
          description,
          steps: normalizedSteps,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        },
      });
    }
  );

  app.delete(
    '/api/v1/workspaces/:workspaceId/workflows/:workflowId',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'workflows:manage'
      );
      const resDb = db
        .prepare(`DELETE FROM workflow_definitions WHERE id = ? AND workspace_id = ?`)
        .run(String(req.params.workflowId || ''), ctx.workspaceId);
      if (resDb.changes === 0) {
        res.status(404).json({ error: 'Workflow not found.' });
        return;
      }
      res.json({ deleted: true });
    }
  );

  app.get(
    '/api/v1/workspaces/:workspaceId/workflows/runs',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'workflows:read'
      );
      const runs = db
        .prepare(
          `SELECT r.id, r.workspace_id AS workspaceId, r.workflow_id AS workflowId,
                  w.name AS workflowName, r.idempotency_key AS idempotencyKey,
                  r.status, r.step_results_json AS stepResultsJson,
                  r.created_at AS createdAt, r.completed_at AS completedAt
           FROM workflow_executions r
           JOIN workflow_definitions w ON w.id = r.workflow_id
           WHERE r.workspace_id = ?
           ORDER BY r.created_at DESC
           LIMIT 40`
        )
        .all(ctx.workspaceId) as Array<Record<string, unknown>>;

      res.json({
        runs: runs.map((r) => ({
          ...r,
          stepResults: (() => {
            try {
              return JSON.parse(String(r.stepResultsJson ?? '[]'));
            } catch {
              return [];
            }
          })(),
        })),
      });
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/workflows/:workflowId/run',
    requireAuth,
    async (req: PlatformAuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = enforceWorkspaceTenant(
          req,
          String(req.params.workspaceId || ''),
          'tools:execute'
        );
        if (!isFeatureEnabled(db, 'feature.workflows.enabled', ctx.workspaceId)) {
          throw new FeatureDisabledError(
            'Workflow execution is temporarily disabled by platform safety controls.',
            'WORKFLOWS_DISABLED'
          );
        }
        const workflowId = String(req.params.workflowId || '');
        const idempotencyKey =
          typeof req.body?.idempotencyKey === 'string' && req.body.idempotencyKey.trim()
            ? req.body.idempotencyKey.trim().slice(0, 120)
            : null;

        if (idempotencyKey) {
          const existingRun = db
            .prepare(
              `SELECT id, workspace_id AS workspaceId, workflow_id AS workflowId,
                      idempotency_key AS idempotencyKey, status, step_results_json AS stepResultsJson,
                      created_at AS createdAt, completed_at AS completedAt
               FROM workflow_executions WHERE workspace_id = ? AND idempotency_key = ?`
            )
            .get(ctx.workspaceId, idempotencyKey) as Record<string, unknown> | undefined;

          if (existingRun) {
            res.json({
              idempotentReplay: true,
              run: {
                ...existingRun,
                stepResults: JSON.parse(String(existingRun.stepResultsJson ?? '[]')),
              },
            });
            return;
          }
        }

        const wf = db
          .prepare(
            `SELECT id, name, steps_json, status FROM workflow_definitions WHERE id = ? AND workspace_id = ?`
          )
          .get(workflowId, ctx.workspaceId) as
          | { id: string; name: string; steps_json: string; status: string }
          | undefined;

        if (!wf || wf.status !== 'active') {
          res.status(404).json({ error: 'Active workflow definition not found in this workspace.' });
          return;
        }

        const steps = JSON.parse(wf.steps_json) as Array<{
          id: string;
          type: 'tool' | 'model';
          label: string;
          toolName?: string;
          input?: Record<string, unknown>;
          prompt?: string;
          modelConfigId?: string;
        }>;

        const stepResults: Array<Record<string, unknown>> = [];
        let overallStatus: 'completed' | 'awaiting_approval' | 'failed' = 'completed';
        let previousText = '';

        for (const step of steps) {
          if (step.type === 'tool') {
            if (!step.toolName) {
              stepResults.push({ stepId: step.id, label: step.label, status: 'failed', error: 'Missing toolName' });
              overallStatus = 'failed';
              break;
            }
            try {
              const rawInput = { ...(step.input ?? {}) };
              for (const [k, v] of Object.entries(rawInput)) {
                if (typeof v === 'string' && v.includes('{{prev}}')) {
                  rawInput[k] = v.replace(/\{\{prev\}\}/g, previousText.slice(0, 4000));
                }
              }
              const result = await executeWorkspaceTool(db, {
                userId: ctx.userId,
                workspaceId: ctx.workspaceId,
                toolName: step.toolName,
                input: rawInput,
                source: 'workflow',
                correlationId: req.correlationId ?? crypto.randomUUID(),
              });
              if (result.status === 'pending_approval') {
                stepResults.push({
                  stepId: step.id,
                  label: step.label,
                  toolName: step.toolName,
                  status: 'pending_approval',
                  approvalId: result.approvalId,
                });
                overallStatus = 'awaiting_approval';
                break;
              }
              previousText = JSON.stringify(result.output);
              stepResults.push({
                stepId: step.id,
                label: step.label,
                toolName: step.toolName,
                status: 'succeeded',
                output: result.output,
              });
            } catch (err) {
              stepResults.push({
                stepId: step.id,
                label: step.label,
                toolName: step.toolName,
                status: 'failed',
                error: err instanceof Error ? err.message : 'Tool error',
              });
              overallStatus = 'failed';
              break;
            }
          } else {
            try {
              const rawPrompt = (step.prompt || 'Summarize the previous step output: {{prev}}').replace(
                /\{\{prev\}\}/g,
                previousText.slice(0, 4000)
              );
              const out = await runModelCompletion(db, {
                workspaceId: ctx.workspaceId,
                userId: ctx.userId,
                provider: 'gemini',
                modelId: 'gemini-4-hydrogen',
                prompt: rawPrompt,
              });
              previousText = out.text;
              stepResults.push({
                stepId: step.id,
                label: step.label,
                status: 'succeeded',
                output: { text: out.text, provider: out.provider, modelId: out.modelId },
              });
            } catch (err) {
              stepResults.push({
                stepId: step.id,
                label: step.label,
                status: 'failed',
                error: err instanceof Error ? err.message : 'Model step error',
              });
              overallStatus = 'failed';
              break;
            }
          }
        }

        const runId = crypto.randomUUID();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO workflow_executions (
            id, workspace_id, workflow_id, triggered_by_user_id, idempotency_key,
            status, step_results_json, created_at, completed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          runId,
          ctx.workspaceId,
          wf.id,
          ctx.userId,
          idempotencyKey,
          overallStatus,
          JSON.stringify(stepResults),
          now,
          overallStatus === 'completed' ? now : null
        );

        recordAuditEvent(db, {
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.userId,
          correlationId: req.correlationId ?? crypto.randomUUID(),
          action: 'workflow.executed',
          resourceType: 'workflow_execution',
          resourceId: runId,
          outcome: overallStatus === 'failed' ? 'failure' : 'success',
          metadata: { workflowId: wf.id, status: overallStatus, idempotencyKey: idempotencyKey ?? 'none' },
        });

        res.json({
          idempotentReplay: false,
          run: {
            id: runId,
            workspaceId: ctx.workspaceId,
            workflowId: wf.id,
            workflowName: wf.name,
            idempotencyKey,
            status: overallStatus,
            stepResults,
            createdAt: now,
            completedAt: overallStatus === 'completed' ? now : null,
          },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // =========================================================================
  // MARCO-POLIT Gateway (MCP Server) & MARCO-POLIT Bridge (Remote MCP Client)
  // =========================================================================
  app.all(
    '/api/v1/mcp/gateway',
    async (req: PlatformAuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = resolveCookieOrBearerForMcp(req);
        if (!auth) {
          res.status(401).json({
            jsonrpc: '2.0',
            error: {
              code: -32001,
              message:
                'Authentication required. Provide a scoped Workspace Personal Access Token (Bearer one_pat_...) or authenticated session + x-one-workspace-id.',
            },
            id: null,
          });
          return;
        }

        if (!isFeatureEnabled(db, 'feature.mcp_gateway.enabled', auth.workspaceId)) {
          res.status(503).json({
            jsonrpc: '2.0',
            error: {
              code: -32003,
              message: 'MCP Gateway is temporarily disabled by platform feature controls.',
            },
            id: null,
          });
          return;
        }

        // Enforce active MCP session quota on initialization
        if (!req.headers['mcp-session-id'] && req.method === 'POST') {
          const planQuota = db
            .prepare(
              `SELECT p.max_mcp_sessions AS maxMcp
               FROM subscriptions s JOIN plans p ON p.code = s.plan_code
               WHERE s.workspace_id = ?`
            )
            .get(auth.workspaceId) as { maxMcp: number } | undefined;
          const activeSessions = db
            .prepare(
              `SELECT COUNT(*) AS count FROM mcp_sessions WHERE workspace_id = ? AND status = 'active'`
            )
            .get(auth.workspaceId) as { count: number };
          if (planQuota && activeSessions.count >= planQuota.maxMcp) {
            res.status(429).json({
              jsonrpc: '2.0',
              error: {
                code: -32002,
                message: `Active MCP session quota (${planQuota.maxMcp}) reached for workspace plan.`,
              },
              id: null,
            });
            return;
          }
        }

        await mcpGateway.handleHttpRequest(req, res, auth);
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/workspaces/:workspaceId/mcp/sessions',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'workspace:read'
      );
      const sessions = db
        .prepare(
          `SELECT ms.id, ms.workspace_id AS workspaceId, ms.user_id AS userId,
                  u.display_name AS userName, ms.client_name AS clientName,
                  ms.status, ms.created_at AS createdAt, ms.last_activity_at AS lastActivityAt
           FROM mcp_sessions ms
           JOIN users u ON u.id = ms.user_id
           WHERE ms.workspace_id = ?
           ORDER BY ms.created_at DESC
           LIMIT 40`
        )
        .all(ctx.workspaceId);
      res.json({ sessions });
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/mcp/sessions/:sessionId/revoke',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'mcp:manage'
      );
      const sessionId = String(req.params.sessionId || '');
      const result = db
        .prepare(
          `UPDATE mcp_sessions SET status = 'revoked', last_activity_at = ?
           WHERE id = ? AND workspace_id = ? AND status = 'active'`
        )
        .run(new Date().toISOString(), sessionId, ctx.workspaceId);
      if (result.changes === 0) {
        res.status(404).json({ error: 'Active MCP session not found.' });
        return;
      }
      recordAuditEvent(db, {
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.userId,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'mcp.session_revoked',
        resourceType: 'mcp_session',
        resourceId: sessionId,
        outcome: 'success',
      });
      res.json({ revoked: true });
    }
  );

  app.get(
    '/api/v1/workspaces/:workspaceId/mcp/bridges',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'integrations:read'
      );
      const rows = db
        .prepare(
          `SELECT id, workspace_id AS workspaceId, name, endpoint_url AS endpointUrl,
                  credential_id AS credentialId, discovered_tools_json AS discoveredToolsJson,
                  status, last_checked_at AS lastCheckedAt, created_at AS createdAt
           FROM mcp_bridges WHERE workspace_id = ? ORDER BY created_at DESC`
        )
        .all(ctx.workspaceId) as Array<Record<string, unknown>>;

      res.json({
        bridges: rows.map((r) => ({
          ...r,
          discoveredTools: (() => {
            try {
              return JSON.parse(String(r.discoveredToolsJson ?? '[]'));
            } catch {
              return [];
            }
          })(),
        })),
      });
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/mcp/bridges',
    requireAuth,
    async (req: PlatformAuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = enforceWorkspaceTenant(
          req,
          String(req.params.workspaceId || ''),
          'mcp:manage'
        );
        const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        const endpointUrl =
          typeof req.body?.endpointUrl === 'string' ? req.body.endpointUrl.trim() : '';
        const credentialId =
          typeof req.body?.credentialId === 'string' && req.body.credentialId.trim()
            ? req.body.credentialId.trim()
            : null;

        if (name.length < 2 || name.length > 80) {
          res.status(400).json({ error: 'Bridge name must be 2–80 characters.' });
          return;
        }

        let verifiedCredId: string | null = null;
        try {
          verifiedCredId = verifyCredentialBelongsToWorkspace(
            db,
            ctx.workspaceId,
            ctx.userId,
            credentialId
          );
        } catch (err) {
          res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid credential.' });
          return;
        }

        const discoveredTools = await probeRemoteMcpServer(db, {
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
          endpointUrl,
          credentialId: verifiedCredId,
        });

        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO mcp_bridges (
            id, workspace_id, name, endpoint_url, credential_id, discovered_tools_json,
            status, last_checked_at, created_by_user_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`
        ).run(
          id,
          ctx.workspaceId,
          name,
          endpointUrl,
          verifiedCredId,
          JSON.stringify(discoveredTools),
          now,
          ctx.userId,
          now
        );

        recordAuditEvent(db, {
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.userId,
          correlationId: req.correlationId ?? crypto.randomUUID(),
          action: 'mcp.bridge_connected',
          resourceType: 'mcp_bridge',
          resourceId: id,
          outcome: 'success',
          metadata: { name, toolCount: discoveredTools.length },
        });

        res.status(201).json({
          bridge: {
            id,
            workspaceId: ctx.workspaceId,
            name,
            endpointUrl,
            credentialId: verifiedCredId,
            discoveredTools,
            status: 'active',
            lastCheckedAt: now,
            createdAt: now,
          },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.delete(
    '/api/v1/workspaces/:workspaceId/mcp/bridges/:bridgeId',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'mcp:manage'
      );
      const resDb = db
        .prepare(`DELETE FROM mcp_bridges WHERE id = ? AND workspace_id = ?`)
        .run(String(req.params.bridgeId || ''), ctx.workspaceId);
      if (resDb.changes === 0) {
        res.status(404).json({ error: 'Remote MCP bridge not found.' });
        return;
      }
      res.json({ deleted: true });
    }
  );

  // =========================================================================
  // MARCO-POLIT Billing (Subscriptions, Independent Purchases, Seats, Webhooks)
  // =========================================================================
  app.get(
    '/api/v1/workspaces/:workspaceId/billing',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'billing:read'
      );

      const plansRaw = db
        .prepare(`SELECT * FROM plans ORDER BY monthly_price_cents ASC`)
        .all() as Array<Record<string, unknown>>;
      const plans = plansRaw.map((p) => {
        const code = String(p.code) as keyof typeof PLAN_COMMERCIAL_TERMS;
        return {
          ...p,
          commercialTerms: PLAN_COMMERCIAL_TERMS[code] ?? null,
        };
      });
      const subscription = db
        .prepare(
          `SELECT s.id, s.workspace_id AS workspaceId, s.plan_code AS planCode,
                  s.provider_subscription_id AS providerSubscriptionId, s.status,
                  s.purchased_seats AS purchasedSeats, s.current_period_start AS currentPeriodStart,
                  s.current_period_end AS currentPeriodEnd, s.grace_until AS graceUntil,
                  p.name AS planName, p.monthly_price_cents AS monthlyPriceCents,
                  p.max_tool_executions_monthly AS maxToolExecutionsMonthly,
                  p.max_connected_apps AS maxConnectedApps,
                  p.max_mcp_sessions AS maxMcpSessions,
                  p.max_storage_mb AS maxStorageMb
           FROM subscriptions s
           JOIN plans p ON p.code = s.plan_code
           WHERE s.workspace_id = ?`
        )
        .get(ctx.workspaceId);

      const billingAccount = db
        .prepare(
          `SELECT id, billing_email AS billingEmail, provider_customer_id AS providerCustomerId
           FROM billing_accounts WHERE workspace_id = ?`
        )
        .get(ctx.workspaceId);

      const seats = db
        .prepare(
          `SELECT sa.id, sa.user_id AS userId, u.email, u.display_name AS displayName,
                  sa.created_at AS allocatedAt
           FROM seat_allocations sa
           JOIN users u ON u.id = sa.user_id
           WHERE sa.workspace_id = ?
           ORDER BY sa.created_at ASC`
        )
        .all(ctx.workspaceId);

      const invoices = db
        .prepare(
          `SELECT id, plan_code AS planCode, amount_cents AS amountCents, currency,
                  status, idempotency_key AS idempotencyKey, created_at AS createdAt
           FROM invoices WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 30`
        )
        .all(ctx.workspaceId);

      const monthStart = new Date();
      monthStart.setUTCDate(1);
      monthStart.setUTCHours(0, 0, 0, 0);
      const usageRows = db
        .prepare(
          `SELECT event_type AS eventType, COALESCE(SUM(units), 0) AS units
           FROM usage_events WHERE workspace_id = ? AND created_at >= ?
           GROUP BY event_type`
        )
        .all(ctx.workspaceId, monthStart.toISOString()) as Array<{
        eventType: string;
        units: number;
      }>;

      res.json({
        plans,
        liveBillingEnabled: isFeatureEnabled(db, 'feature.live_billing.enabled', ctx.workspaceId),
        subscription,
        billingAccount,
        seats,
        invoices,
        usage: usageRows,
      });
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/billing/checkout',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'billing:manage'
      );

      const planCode = req.body?.planCode as 'free' | 'plus' | 'team' | 'enterprise';
      const seats = typeof req.body?.seats === 'number' ? Math.floor(req.body.seats) : undefined;
      const idempotencyKey =
        typeof req.body?.idempotencyKey === 'string' && req.body.idempotencyKey.trim()
          ? req.body.idempotencyKey.trim().slice(0, 120)
          : `chk_${ctx.workspaceId}_${crypto.randomUUID()}`;

      const session = createCheckoutSession(db, {
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        planCode,
        seats,
        idempotencyKey,
        correlationId: req.correlationId ?? crypto.randomUUID(),
      });

      res.status(session.idempotentReplay ? 200 : 201).json(session);
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/billing/seats/allocate',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'billing:manage'
      );
      const targetUserId =
        typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
      if (!targetUserId) {
        res.status(400).json({ error: 'userId is required to allocate a seat.' });
        return;
      }

      const result = allocateWorkspaceSeat(db, {
        workspaceId: ctx.workspaceId,
        targetUserId,
        actorUserId: ctx.userId,
        correlationId: req.correlationId ?? crypto.randomUUID(),
      });
      res.status(result.alreadySeated ? 200 : 201).json(result);
    }
  );

  app.delete(
    '/api/v1/workspaces/:workspaceId/billing/seats/:userId',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'billing:manage'
      );
      const targetUserId = String(req.params.userId || '');
      const result = releaseWorkspaceSeat(db, {
        workspaceId: ctx.workspaceId,
        targetUserId,
        actorUserId: ctx.userId,
        correlationId: req.correlationId ?? crypto.randomUUID(),
      });
      res.json(result);
    }
  );

  app.post('/api/v1/billing/webhooks', (req: PlatformAuthenticatedRequest, res: Response) => {
    const signature = String(req.headers['x-one-signature'] ?? '');
    const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
    const outcome = processVerifiedWebhook(
      db,
      rawBody,
      signature,
      req.correlationId ?? crypto.randomUUID()
    );
    res.json(outcome);
  });

  if (process.env.NODE_ENV !== 'production') {
    app.post(
      '/api/v1/workspaces/:workspaceId/billing/sandbox-complete',
      requireAuth,
      (req: PlatformAuthenticatedRequest, res: Response) => {
        const ctx = enforceWorkspaceTenant(
          req,
          String(req.params.workspaceId || ''),
          'billing:manage'
        );

        const sub = db
          .prepare(`SELECT provider_subscription_id FROM subscriptions WHERE workspace_id = ?`)
          .get(ctx.workspaceId) as { provider_subscription_id: string } | undefined;
        if (!sub) {
          throw new BillingError('Workspace subscription missing.', 404, 'SUBSCRIPTION_NOT_FOUND');
        }

        const eventType = req.body?.eventType || 'payment.succeeded';
        const payload = JSON.stringify({
          provider: 'one_sandbox_billing',
          eventId: `evt_${crypto.randomUUID()}`,
          eventType,
          eventCreatedAt: new Date().toISOString(),
          workspaceId: ctx.workspaceId,
          providerSubscriptionId: sub.provider_subscription_id,
          planCode: req.body?.planCode,
          purchasedSeats: req.body?.purchasedSeats,
          invoiceId: req.body?.invoiceId,
        });
        const sig = signWebhookPayload(payload);
        const outcome = processVerifiedWebhook(
          db,
          payload,
          sig,
          req.correlationId ?? crypto.randomUUID()
        );
        res.json(outcome);
      }
    );
  }

  // =========================================================================
  // MARCO-POLIT API (Scoped Personal Access Tokens), MARCO-POLIT Monitor, MARCO-POLIT Admin
  // =========================================================================
  app.get(
    '/api/v1/workspaces/:workspaceId/api-keys',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'api_keys:manage'
      );
      const keys = db
        .prepare(
          `SELECT id, workspace_id AS workspaceId, name, key_prefix AS keyPrefix,
                  scopes_json AS scopesJson, status, last_used_at AS lastUsedAt,
                  expires_at AS expiresAt, created_at AS createdAt, revoked_at AS revokedAt
           FROM api_keys WHERE workspace_id = ?
           ORDER BY created_at DESC`
        )
        .all(ctx.workspaceId) as Array<Record<string, unknown>>;

      res.json({
        apiKeys: keys.map((k) => ({
          ...k,
          scopes: (() => {
            try {
              return JSON.parse(String(k.scopesJson ?? '[]'));
            } catch {
              return [];
            }
          })(),
        })),
      });
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/api-keys',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'api_keys:manage'
      );

      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const rawScopes = Array.isArray(req.body?.scopes)
        ? req.body.scopes.filter((s: unknown): s is string => typeof s === 'string')
        : ['mcp:use', 'tools:execute'];

      if (name.length < 2 || name.length > 80) {
        res.status(400).json({ error: 'Token name must be 2–80 characters.' });
        return;
      }

      const { raw, hash } = generateOpaqueToken();
      const rawToken = `one_pat_${raw}`;
      const tokenHash = crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
      const keyPrefix = rawToken.slice(0, 14);
      const id = crypto.randomUUID();
      const now = new Date().toISOString();

      void hash; // unused raw helper hash; we hash the prefixed token so Bearer verification matches

      db.prepare(
        `INSERT INTO api_keys (id, workspace_id, user_id, name, key_prefix, token_hash, scopes_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`
      ).run(id, ctx.workspaceId, ctx.userId, name, keyPrefix, tokenHash, JSON.stringify(rawScopes), now);

      recordAuditEvent(db, {
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.userId,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'api_key.created',
        resourceType: 'api_key',
        resourceId: id,
        outcome: 'success',
        metadata: { name, keyPrefix, scopes: rawScopes },
        forbiddenSecrets: [rawToken],
      });

      res.status(201).json({
        apiKey: {
          id,
          workspaceId: ctx.workspaceId,
          name,
          keyPrefix,
          scopes: rawScopes,
          status: 'active',
          createdAt: now,
        },
        plaintextToken: rawToken,
      });
    }
  );

  app.delete(
    '/api/v1/workspaces/:workspaceId/api-keys/:keyId',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'api_keys:manage'
      );
      const keyId = String(req.params.keyId || '');
      const now = new Date().toISOString();
      const result = db
        .prepare(
          `UPDATE api_keys SET status = 'revoked', revoked_at = ?
           WHERE id = ? AND workspace_id = ? AND status = 'active'`
        )
        .run(now, keyId, ctx.workspaceId);

      if (result.changes === 0) {
        res.status(404).json({ error: 'Active API key not found in this workspace.' });
        return;
      }

      mcpGateway.revokeWorkspaceTokenSessions(keyId);

      recordAuditEvent(db, {
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.userId,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'api_key.revoked',
        resourceType: 'api_key',
        resourceId: keyId,
        outcome: 'success',
      });

      res.json({ revoked: true });
    }
  );

  app.get('/api/v1/openapi.json', (_req, res) => {
    res.json(buildOpenApiSpec());
  });

  app.get(
    '/api/v1/workspaces/:workspaceId/monitor',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'monitor:read'
      );
      res.json(getMonitorSnapshot(db, ctx.workspaceId));
    }
  );

  app.get(
    '/api/v1/workspaces/:workspaceId/admin/policy',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'workspace:read'
      );
      const policy = db
        .prepare(
          `SELECT workspace_id AS workspaceId, require_approval_for_writes AS requireApprovalForWrites,
                  allow_custom_egress AS allowCustomEgress, retention_days AS retentionDays, updated_at AS updatedAt
           FROM workspace_policies WHERE workspace_id = ?`
        )
        .get(ctx.workspaceId) as
        | {
            workspaceId: string;
            requireApprovalForWrites: number;
            allowCustomEgress: number;
            retentionDays: number;
            updatedAt: string;
          }
        | undefined;

      res.json({
        policy: policy
          ? {
              ...policy,
              requireApprovalForWrites: policy.requireApprovalForWrites === 1,
              allowCustomEgress: policy.allowCustomEgress === 1,
            }
          : {
              workspaceId: ctx.workspaceId,
              requireApprovalForWrites: true,
              allowCustomEgress: true,
              retentionDays: 90,
              updatedAt: new Date().toISOString(),
            },
      });
    }
  );

  app.patch(
    '/api/v1/workspaces/:workspaceId/admin/policy',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'workspace:update'
      );

      const requireApprovalForWrites =
        req.body?.requireApprovalForWrites !== undefined
          ? Boolean(req.body.requireApprovalForWrites)
          : true;
      const allowCustomEgress =
        req.body?.allowCustomEgress !== undefined ? Boolean(req.body.allowCustomEgress) : true;
      const retentionDaysRaw = Number(req.body?.retentionDays ?? 90);
      const retentionDays = Math.min(3650, Math.max(7, Math.floor(retentionDaysRaw) || 90));
      const now = new Date().toISOString();

      db.prepare(
        `INSERT INTO workspace_policies (workspace_id, require_approval_for_writes, allow_custom_egress, retention_days, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (workspace_id) DO UPDATE SET
           require_approval_for_writes = excluded.require_approval_for_writes,
           allow_custom_egress = excluded.allow_custom_egress,
           retention_days = excluded.retention_days,
           updated_at = excluded.updated_at`
      ).run(
        ctx.workspaceId,
        requireApprovalForWrites ? 1 : 0,
        allowCustomEgress ? 1 : 0,
        retentionDays,
        now
      );

      recordAuditEvent(db, {
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.userId,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'admin.policy_updated',
        resourceType: 'workspace_policy',
        resourceId: ctx.workspaceId,
        outcome: 'success',
        metadata: { requireApprovalForWrites, allowCustomEgress, retentionDays },
      });

      res.json({
        policy: {
          workspaceId: ctx.workspaceId,
          requireApprovalForWrites,
          allowCustomEgress,
          retentionDays,
          updatedAt: now,
        },
      });
    }
  );

  // Server-evaluated platform feature flags visibility (read-only to workspace tenants)
  app.get(
    '/api/v1/workspaces/:workspaceId/feature-flags',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'monitor:read'
      );
      res.json({ flags: listFeatureFlagsForWorkspace(db, ctx.workspaceId) });
    }
  );

  // Structured support & user feedback with secret-leak guard and consent tracking
  const VALID_FEEDBACK_CATEGORIES = new Set([
    'bug',
    'feature',
    'integration',
    'billing',
    'performance',
    'security',
    'ux',
  ]);

  app.get(
    '/api/v1/workspaces/:workspaceId/feedback',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'workspace:read'
      );
      const items = db
        .prepare(
          `SELECT id, workspace_id AS workspaceId, category, subject, message,
                  consent_to_contact AS consentToContact, status, created_at AS createdAt
           FROM support_feedback
           WHERE workspace_id = ? AND user_id = ?
           ORDER BY created_at DESC LIMIT 30`
        )
        .all(ctx.workspaceId, ctx.userId) as Array<Record<string, unknown>>;

      res.json({
        feedback: items.map((i) => ({
          ...i,
          consentToContact: Boolean(i.consentToContact),
        })),
      });
    }
  );

  app.post(
    '/api/v1/workspaces/:workspaceId/feedback',
    requireAuth,
    (req: PlatformAuthenticatedRequest, res: Response) => {
      const ctx = enforceWorkspaceTenant(
        req,
        String(req.params.workspaceId || ''),
        'workspace:read'
      );
      const category = typeof req.body?.category === 'string' ? req.body.category.trim() : '';
      const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
      const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
      const consentToContact = Boolean(req.body?.consentToContact);

      if (!VALID_FEEDBACK_CATEGORIES.has(category)) {
        res.status(400).json({ error: 'Invalid feedback category.' });
        return;
      }
      if (subject.length < 3 || subject.length > 120) {
        res.status(400).json({ error: 'Subject must be 3–120 characters.' });
        return;
      }
      if (message.length < 10 || message.length > 2000) {
        res.status(400).json({ error: 'Message must be 10–2000 characters.' });
        return;
      }

      const secretPattern = /(AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|one_pat_[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,})/;
      if (secretPattern.test(subject) || secretPattern.test(message)) {
        res.status(400).json({
          error:
            'Never include API keys, passwords, or Bearer tokens in support or feedback requests. Store credentials only in MARCO-POLIT Vault.',
          code: 'SECRET_IN_SUPPORT_TICKET_BLOCKED',
        });
        return;
      }

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO support_feedback (id, workspace_id, user_id, category, subject, message, consent_to_contact, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`
      ).run(id, ctx.workspaceId, ctx.userId, category, subject, message, consentToContact ? 1 : 0, now);

      recordAuditEvent(db, {
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.userId,
        correlationId: req.correlationId ?? crypto.randomUUID(),
        action: 'support.feedback_submitted',
        resourceType: 'support_feedback',
        resourceId: id,
        outcome: 'success',
        metadata: { category, consentToContact },
      });

      res.status(201).json({
        item: {
          id,
          workspaceId: ctx.workspaceId,
          category,
          subject,
          message,
          consentToContact,
          status: 'open',
          createdAt: now,
        },
      });
    }
  );
}
