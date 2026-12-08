import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { executeWorkspaceTool, getAuthorizedWorkspaceTools } from './connectors';
import { recordAuditEvent, resolveTenantContext } from './db';
import { validateOutboundUrl } from './egress-guard';
import { decryptSecret } from './vault';

interface GatewaySessionEntry {
  sessionId: string;
  userId: string;
  workspaceId: string;
  tokenId: string | null;
  transport: StreamableHTTPServerTransport;
  server: Server;
}

export class McpGatewayManager {
  private readonly sessions = new Map<string, GatewaySessionEntry>();
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private createTenantServer(context: {
    userId: string;
    workspaceId: string;
    tokenId: string | null;
  }): Server {
    const server = new Server(
      { name: 'one-mcp-gateway', version: '1.0.0' },
      { capabilities: { tools: {} } }
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => {
      // Re-verify active membership & token on every discovery call
      resolveTenantContext(this.db, {
        userId: context.userId,
        workspaceId: context.workspaceId,
        requiredPermission: 'tools:execute',
        correlationId: crypto.randomUUID(),
      });
      if (context.tokenId) {
        const tok = this.db
          .prepare(`SELECT status FROM api_keys WHERE id = ? AND workspace_id = ?`)
          .get(context.tokenId, context.workspaceId) as { status: string } | undefined;
        if (!tok || tok.status !== 'active') {
          throw new Error('MCP access token has been revoked.');
        }
      }

      const tools = getAuthorizedWorkspaceTools(this.db, context.workspaceId).filter(
        (t) => t.enabled
      );
      return {
        tools: tools.map((t) => ({
          name: t.name,
          description: `[${t.riskLevel === 'consequential' ? 'Requires Approval' : 'Read-Only'}] ${t.description}`,
          inputSchema: t.inputSchema as { type: 'object'; properties?: Record<string, object> },
        })),
      };
    });

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const correlationId = crypto.randomUUID();
      if (context.tokenId) {
        const tok = this.db
          .prepare(`SELECT status FROM api_keys WHERE id = ? AND workspace_id = ?`)
          .get(context.tokenId, context.workspaceId) as { status: string } | undefined;
        if (!tok || tok.status !== 'active') {
          return {
            isError: true,
            content: [{ type: 'text', text: 'Access denied: MCP token revoked.' }],
          };
        }
      }

      const toolName = request.params.name;
      const args = (request.params.arguments ?? {}) as Record<string, unknown>;
      const approvedByApprovalId =
        typeof args._oneApprovalId === 'string' ? args._oneApprovalId : undefined;
      const cleanArgs = { ...args };
      delete cleanArgs._oneApprovalId;

      try {
        const result = await executeWorkspaceTool(this.db, {
          userId: context.userId,
          workspaceId: context.workspaceId,
          toolName,
          input: cleanArgs,
          source: 'mcp_gateway',
          correlationId,
          approvedByApprovalId,
        });

        if (result.status === 'pending_approval') {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  status: 'pending_approval',
                  approvalId: result.approvalId,
                  message:
                    'Consequential operation requires explicit human approval in the MARCO-POLIT console before execution.',
                }),
              },
            ],
          };
        }

        return {
          content: [{ type: 'text', text: JSON.stringify(result.output) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: err instanceof Error ? err.message : 'Tool execution denied or failed.',
            },
          ],
        };
      }
    });

    return server;
  }

  async handleHttpRequest(
    req: Request,
    res: Response,
    auth: { userId: string; workspaceId: string; tokenId: string | null; clientName: string }
  ): Promise<void> {
    const correlationId = crypto.randomUUID();

    // Enforce workspace membership & MCP quota
    resolveTenantContext(this.db, {
      userId: auth.userId,
      workspaceId: auth.workspaceId,
      requiredPermission: 'tools:execute',
      correlationId,
    });

    const headerSessionId = req.headers['mcp-session-id'];
    const sessionIdStr = typeof headerSessionId === 'string' ? headerSessionId : undefined;

    if (sessionIdStr) {
      const entry = this.sessions.get(sessionIdStr);
      if (!entry || entry.userId !== auth.userId || entry.workspaceId !== auth.workspaceId) {
        recordAuditEvent(this.db, {
          workspaceId: auth.workspaceId,
          actorUserId: auth.userId,
          correlationId,
          action: 'mcp.session_isolation_blocked',
          resourceType: 'mcp_session',
          resourceId: sessionIdStr,
          outcome: 'denied',
        });
        res.status(403).json({
          jsonrpc: '2.0',
          error: { code: -32001, message: 'MCP session does not belong to this authenticated workspace.' },
          id: null,
        });
        return;
      }

      if (req.method === 'DELETE') {
        await entry.transport.handleRequest(req, res);
        this.sessions.delete(sessionIdStr);
        this.db
          .prepare(`UPDATE mcp_sessions SET status = 'closed', last_activity_at = ? WHERE id = ?`)
          .run(new Date().toISOString(), sessionIdStr);
        return;
      }

      this.db
        .prepare(`UPDATE mcp_sessions SET last_activity_at = ? WHERE id = ?`)
        .run(new Date().toISOString(), sessionIdStr);
      await entry.transport.handleRequest(req, res, req.body);
      return;
    }

    if (req.method !== 'POST') {
      res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Missing mcp-session-id header for non-initialization request.' },
        id: null,
      });
      return;
    }

    const newSessionId = crypto.randomUUID();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => newSessionId,
    });
    const server = this.createTenantServer({
      userId: auth.userId,
      workspaceId: auth.workspaceId,
      tokenId: auth.tokenId,
    });

    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO mcp_sessions (id, workspace_id, user_id, client_name, status, created_at, last_activity_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?)`
      )
      .run(newSessionId, auth.workspaceId, auth.userId, auth.clientName.slice(0, 80), now, now);

    this.sessions.set(newSessionId, {
      sessionId: newSessionId,
      userId: auth.userId,
      workspaceId: auth.workspaceId,
      tokenId: auth.tokenId,
      transport,
      server,
    });

    transport.onclose = () => {
      this.sessions.delete(newSessionId);
      try {
        this.db
          .prepare(`UPDATE mcp_sessions SET status = 'closed', last_activity_at = ? WHERE id = ?`)
          .run(new Date().toISOString(), newSessionId);
      } catch {
        // ignore if DB already closed during test teardown
      }
    };

    recordAuditEvent(this.db, {
      workspaceId: auth.workspaceId,
      actorUserId: auth.userId,
      correlationId,
      action: 'mcp.session_started',
      resourceType: 'mcp_session',
      resourceId: newSessionId,
      outcome: 'success',
      metadata: { clientName: auth.clientName },
    });

    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }

  revokeWorkspaceTokenSessions(tokenId: string): void {
    for (const [sid, entry] of this.sessions.entries()) {
      if (entry.tokenId === tokenId) {
        entry.transport.close().catch(() => {});
        this.sessions.delete(sid);
      }
    }
  }

  revokeUserSessions(userId: string): void {
    for (const [sid, entry] of this.sessions.entries()) {
      if (entry.userId === userId) {
        entry.transport.close().catch(() => {});
        this.sessions.delete(sid);
      }
    }
  }
}

export async function probeRemoteMcpServer(
  db: DatabaseSync,
  params: {
    workspaceId: string;
    userId: string;
    endpointUrl: string;
    credentialId?: string | null;
    allowHttpLocalTest?: boolean;
  }
): Promise<Array<{ name: string; description: string }>> {
  const validatedUrl = await validateOutboundUrl(params.endpointUrl, {
    allowHttpLocalTest: params.allowHttpLocalTest,
  });

  let bearerToken: string | null = null;
  if (params.credentialId) {
    const cred = db
      .prepare(
        `SELECT id, workspace_id, owner_user_id, scope, provider, status,
                ciphertext, iv, auth_tag, wrapped_dek, dek_iv, dek_auth_tag, key_version
         FROM vault_credentials WHERE id = ? AND workspace_id = ?`
      )
      .get(params.credentialId, params.workspaceId) as
      | {
          id: string;
          workspace_id: string;
          owner_user_id: string;
          scope: string;
          provider: string;
          status: string;
          ciphertext: string;
          iv: string;
          auth_tag: string;
          wrapped_dek: string;
          dek_iv: string;
          dek_auth_tag: string;
          key_version: number;
        }
      | undefined;

    if (!cred || cred.status !== 'active') {
      throw new Error('Bridge credential not found or revoked.');
    }
    if (cred.scope === 'personal' && cred.owner_user_id !== params.userId) {
      throw new Error('Cannot bind another member personal credential.');
    }
    bearerToken = decryptSecret(
      {
        ciphertext: cred.ciphertext,
        iv: cred.iv,
        authTag: cred.auth_tag,
        wrappedDek: cred.wrapped_dek,
        dekIv: cred.dek_iv,
        dekAuthTag: cred.dek_auth_tag,
        keyVersion: cred.key_version,
      },
      { workspaceId: cred.workspace_id, credentialId: cred.id, provider: cred.provider }
    );
  }

  const client = new Client({ name: 'one-bridge-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(validatedUrl, {
    requestInit: bearerToken
      ? { headers: { Authorization: `Bearer ${bearerToken}` } }
      : undefined,
  });

  try {
    await client.connect(transport);
    const listed = await client.listTools();
    return (listed.tools ?? []).map((t) => ({
      name: t.name,
      description: t.description ?? '',
    }));
  } finally {
    bearerToken = null;
    await transport.close().catch(() => {});
  }
}
