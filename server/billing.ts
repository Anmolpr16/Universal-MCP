import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { recordAuditEvent, withTransaction } from './db';

let volatileDevWebhookSecret: string | null = null;

export function getWebhookSecret(): string {
  const env = process.env.ONE_WEBHOOK_SECRET;
  if (env && env.trim().length > 0) {
    return env.trim();
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('ONE_WEBHOOK_SECRET is required in production.');
  }
  if (!volatileDevWebhookSecret) {
    volatileDevWebhookSecret = crypto.randomBytes(32).toString('hex');
  }
  return volatileDevWebhookSecret;
}

export function signWebhookPayload(rawPayload: string, secret = getWebhookSecret()): string {
  return crypto.createHmac('sha256', secret).update(rawPayload, 'utf8').digest('hex');
}

export function verifyWebhookSignature(
  rawPayload: string,
  signatureHex: string,
  secret = getWebhookSecret()
): boolean {
  const expected = signWebhookPayload(rawPayload, secret);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(signatureHex.trim(), 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export class BillingError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 400, code = 'BILLING_ERROR') {
    super(message);
    this.name = 'BillingError';
    this.statusCode = statusCode;
    this.code = code;
  }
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

export const PLAN_COMMERCIAL_TERMS: Record<
  'free' | 'plus' | 'team' | 'enterprise',
  PlanCommercialTerms
> = {
  free: {
    currency: 'USD',
    annualPricing: 'N/A ($0/mo)',
    taxesPolicy: 'No charges on Free tier.',
    workspacesLimit: '1 Personal workspace (no multi-seat Org billing)',
    aiProvidersPolicy: 'BYO API key (Gemini/OpenAI/Anthropic/HTTPS); 250 tool runs/mo',
    supportLevel: 'Self-service Help Centre (no SLA)',
    teamFeatures: 'Not included',
    enterpriseFeatures: 'Not included',
    overagePolicy: 'Hard stop at 250 tool executions/month; no automatic charges.',
    cancellationPolicy: 'Delete or export data anytime in Account Settings.',
  },
  plus: {
    currency: 'USD',
    annualPricing: 'Not yet enabled pre-GA',
    taxesPolicy: 'Applicable GST/VAT added at live checkout.',
    workspacesLimit: 'Personal + created Org trial (1 paid seat included)',
    aiProvidersPolicy: 'BYO API key; up to 4 configured AI providers per workspace',
    supportLevel: 'Email support (business hours once GA)',
    teamFeatures: 'Single-seat individual usage',
    enterpriseFeatures: 'Not included',
    overagePolicy: 'Hard stop at 5,000 tool runs/month; no hidden overages.',
    cancellationPolicy: 'Cancel anytime before renewal; 7-day failed-payment grace period.',
  },
  team: {
    currency: 'USD',
    annualPricing: 'Not yet enabled pre-GA',
    taxesPolicy: 'Applicable GST/VAT added at live checkout.',
    workspacesLimit: 'Organization workspace (5 included seats)',
    aiProvidersPolicy: 'BYO API key; shared Org Vault credentials + approval gates',
    supportLevel: 'Priority email support (once GA)',
    teamFeatures: '7-role RBAC, seat allocation, shared workflows & approvals',
    enterpriseFeatures: 'Audit retention 7–3,650 days (no SAML SSO yet)',
    overagePolicy: '$15/mo per extra seat; hard stop at 25,000 tool runs/month.',
    cancellationPolicy: 'Cancel anytime before renewal; 7-day failed-payment grace period.',
  },
  enterprise: {
    currency: 'USD',
    annualPricing: 'Custom annual contract (GA only)',
    taxesPolicy: 'Applicable GST/VAT/withholding handled via invoice.',
    workspacesLimit: 'Multi-team Organization workspaces (25 included seats)',
    aiProvidersPolicy: 'BYO API key + custom HTTPS model gateways',
    supportLevel: 'Dedicated escalation contact & DPA (GA only)',
    teamFeatures: 'Full RBAC, write approvals, scoped PATs & MCP governance',
    enterpriseFeatures: 'Custom DPA, higher quotas (250k runs/mo cap; never unlimited)',
    overagePolicy: '$15/mo per extra seat; hard cap at 250,000 runs/mo unless contracted.',
    cancellationPolicy: 'Contract terms or 30-day notice; exportable audit & workspace JSON.',
  },
};

export function createCheckoutSession(
  db: DatabaseSync,
  params: {
    workspaceId: string;
    userId: string;
    planCode: 'free' | 'plus' | 'team' | 'enterprise';
    seats?: number;
    idempotencyKey: string;
    correlationId: string;
  }
) {
  const plan = db
    .prepare(`SELECT * FROM plans WHERE code = ?`)
    .get(params.planCode) as
    | {
        code: string;
        name: string;
        plan_type: 'individual' | 'team';
        monthly_price_cents: number;
        included_seats: number;
      }
    | undefined;

  if (!plan) {
    throw new BillingError('Requested plan tier does not exist.', 404, 'PLAN_NOT_FOUND');
  }

  const ws = db
    .prepare(`SELECT workspace_type FROM workspaces WHERE id = ?`)
    .get(params.workspaceId) as { workspace_type: 'personal' | 'organization' } | undefined;
  if (!ws) {
    throw new BillingError('Workspace not found.', 404, 'WORKSPACE_NOT_FOUND');
  }
  if (ws.workspace_type === 'personal' && plan.plan_type === 'team') {
    throw new BillingError(
      'Team and Enterprise plans require an organization workspace.',
      400,
      'INVALID_PLAN_FOR_WORKSPACE'
    );
  }

  const requestedSeats = Math.max(plan.included_seats, params.seats ?? plan.included_seats);
  const extraSeats = Math.max(0, requestedSeats - plan.included_seats);
  const amountCents = plan.monthly_price_cents + extraSeats * 1500;

  return withTransaction(db, () => {
    const existingInvoice = db
      .prepare(
        `SELECT id, workspace_id AS workspaceId, plan_code AS planCode, amount_cents AS amountCents, status, created_at AS createdAt
         FROM invoices WHERE idempotency_key = ?`
      )
      .get(params.idempotencyKey) as
      | {
          id: string;
          workspaceId: string;
          planCode: string;
          amountCents: number;
          status: string;
          createdAt: string;
        }
      | undefined;

    if (existingInvoice) {
      if (existingInvoice.workspaceId !== params.workspaceId) {
        throw new BillingError('Idempotency key belongs to a different tenant.', 403, 'TENANT_MISMATCH');
      }
      return { invoice: existingInvoice, idempotentReplay: true, purchasedSeats: requestedSeats };
    }

    const sub = db
      .prepare(`SELECT id, provider_subscription_id FROM subscriptions WHERE workspace_id = ?`)
      .get(params.workspaceId) as { id: string; provider_subscription_id: string } | undefined;

    const invoiceId = crypto.randomUUID();
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO invoices (id, workspace_id, subscription_id, idempotency_key, plan_code, amount_cents, currency, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'usd', 'pending', ?)`
    ).run(invoiceId, params.workspaceId, sub?.id ?? null, params.idempotencyKey, plan.code, amountCents, now);

    recordAuditEvent(db, {
      workspaceId: params.workspaceId,
      actorUserId: params.userId,
      correlationId: params.correlationId,
      action: 'billing.checkout_created',
      resourceType: 'invoice',
      resourceId: invoiceId,
      outcome: 'success',
      metadata: { planCode: plan.code, seats: requestedSeats, amountCents },
    });

    return {
      invoice: {
        id: invoiceId,
        workspaceId: params.workspaceId,
        planCode: plan.code,
        amountCents,
        status: 'pending',
        createdAt: now,
      },
      providerSubscriptionId: sub?.provider_subscription_id ?? null,
      purchasedSeats: requestedSeats,
      idempotentReplay: false,
    };
  });
}

export interface BillingWebhookEvent {
  provider: string;
  eventId: string;
  eventType:
    | 'payment.succeeded'
    | 'payment.failed'
    | 'subscription.upgraded'
    | 'subscription.downgraded'
    | 'subscription.canceled'
    | 'charge.refunded'
    | 'charge.disputed';
  eventCreatedAt: string;
  workspaceId: string;
  providerSubscriptionId: string;
  planCode?: 'free' | 'plus' | 'team' | 'enterprise';
  purchasedSeats?: number;
  invoiceId?: string;
}

export function processVerifiedWebhook(
  db: DatabaseSync,
  rawBody: string,
  signatureHex: string,
  correlationId: string
): { processed: boolean; duplicate: boolean; staleOutOfOrder: boolean; status?: string } {
  if (!verifyWebhookSignature(rawBody, signatureHex)) {
    throw new BillingError('Invalid webhook cryptographic signature.', 401, 'INVALID_WEBHOOK_SIGNATURE');
  }

  let event: BillingWebhookEvent;
  try {
    event = JSON.parse(rawBody) as BillingWebhookEvent;
  } catch {
    throw new BillingError('Malformed webhook JSON payload.', 400, 'INVALID_WEBHOOK_PAYLOAD');
  }

  if (!event.eventId || !event.provider || !event.workspaceId || !event.providerSubscriptionId) {
    throw new BillingError('Missing required webhook identifiers.', 400, 'INVALID_WEBHOOK_FIELDS');
  }

  const payloadHash = crypto.createHash('sha256').update(rawBody, 'utf8').digest('hex');

  return withTransaction(db, () => {
    const dup = db
      .prepare(`SELECT id FROM payment_webhook_events WHERE provider = ? AND event_id = ?`)
      .get(event.provider, event.eventId);

    if (dup) {
      return { processed: false, duplicate: true, staleOutOfOrder: false };
    }

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO payment_webhook_events (id, provider, event_id, event_type, payload_hash, processed_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(crypto.randomUUID(), event.provider, event.eventId, event.eventType, payloadHash, now);

    const sub = db
      .prepare(
        `SELECT id, workspace_id, plan_code, status, purchased_seats, last_event_at
         FROM subscriptions WHERE provider_subscription_id = ? AND workspace_id = ?`
      )
      .get(event.providerSubscriptionId, event.workspaceId) as
      | {
          id: string;
          workspace_id: string;
          plan_code: string;
          status: string;
          purchased_seats: number;
          last_event_at: string;
        }
      | undefined;

    if (!sub) {
      throw new BillingError(
        'Subscription matching provider_subscription_id and workspace_id was not found.',
        404,
        'SUBSCRIPTION_NOT_FOUND'
      );
    }

    // Out-of-order protection: ignore stale events older than last applied authoritative event
    if (event.eventCreatedAt && event.eventCreatedAt < sub.last_event_at) {
      recordAuditEvent(db, {
        workspaceId: sub.workspace_id,
        actorUserId: null,
        correlationId,
        action: 'billing.webhook_ignored_out_of_order',
        resourceType: 'subscription',
        resourceId: sub.id,
        outcome: 'success',
        metadata: { eventId: event.eventId, eventType: event.eventType },
      });
      return { processed: false, duplicate: false, staleOutOfOrder: true, status: sub.status };
    }

    let nextStatus = sub.status;
    let nextPlan = event.planCode ?? sub.plan_code;
    let nextSeats = event.purchasedSeats ?? sub.purchased_seats;
    let graceUntil: string | null = null;
    const periodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    if (
      event.eventType === 'payment.succeeded' ||
      event.eventType === 'subscription.upgraded' ||
      event.eventType === 'subscription.downgraded'
    ) {
      nextStatus = 'active';
      if (event.invoiceId) {
        db.prepare(`UPDATE invoices SET status = 'paid' WHERE id = ? AND workspace_id = ?`).run(
          event.invoiceId,
          sub.workspace_id
        );
      }
    } else if (event.eventType === 'payment.failed') {
      // Explicit 7-day grace period; never silently delete customer data
      nextStatus = 'grace_period';
      graceUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      if (event.invoiceId) {
        db.prepare(`UPDATE invoices SET status = 'failed' WHERE id = ? AND workspace_id = ?`).run(
          event.invoiceId,
          sub.workspace_id
        );
      }
    } else if (event.eventType === 'subscription.canceled') {
      nextStatus = 'canceled';
    } else if (event.eventType === 'charge.refunded') {
      nextStatus = 'canceled';
      nextPlan = 'free';
      nextSeats = 1;
      if (event.invoiceId) {
        db.prepare(`UPDATE invoices SET status = 'refunded' WHERE id = ? AND workspace_id = ?`).run(
          event.invoiceId,
          sub.workspace_id
        );
      }
    } else if (event.eventType === 'charge.disputed') {
      nextStatus = 'past_due';
      if (event.invoiceId) {
        db.prepare(`UPDATE invoices SET status = 'disputed' WHERE id = ? AND workspace_id = ?`).run(
          event.invoiceId,
          sub.workspace_id
        );
      }
    }

    db.prepare(
      `UPDATE subscriptions
       SET plan_code = ?, status = ?, purchased_seats = ?, grace_until = ?,
           current_period_end = ?, last_event_at = ?, updated_at = ?
       WHERE id = ? AND workspace_id = ?`
    ).run(
      nextPlan,
      nextStatus,
      nextSeats,
      graceUntil,
      periodEnd,
      event.eventCreatedAt || now,
      now,
      sub.id,
      sub.workspace_id
    );

    recordAuditEvent(db, {
      workspaceId: sub.workspace_id,
      actorUserId: null,
      correlationId,
      action: `billing.${event.eventType}`,
      resourceType: 'subscription',
      resourceId: sub.id,
      outcome: 'success',
      metadata: { eventId: event.eventId, nextPlan, nextStatus, nextSeats },
    });

    return { processed: true, duplicate: false, staleOutOfOrder: false, status: nextStatus };
  });
}

export function allocateWorkspaceSeat(
  db: DatabaseSync,
  params: {
    workspaceId: string;
    targetUserId: string;
    actorUserId: string;
    correlationId: string;
  }
) {
  return withTransaction(db, () => {
    const member = db
      .prepare(
        `SELECT id FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND status = 'active'`
      )
      .get(params.workspaceId, params.targetUserId);
    if (!member) {
      throw new BillingError('User must be an active workspace member to receive a seat.', 404, 'MEMBER_NOT_FOUND');
    }

    const sub = db
      .prepare(
        `SELECT id, purchased_seats, status FROM subscriptions WHERE workspace_id = ?`
      )
      .get(params.workspaceId) as
      | { id: string; purchased_seats: number; status: string }
      | undefined;

    if (!sub || sub.status === 'canceled') {
      throw new BillingError('No active subscription found for this workspace.', 409, 'NO_ACTIVE_SUBSCRIPTION');
    }

    const existingSeat = db
      .prepare(`SELECT id FROM seat_allocations WHERE workspace_id = ? AND user_id = ?`)
      .get(params.workspaceId, params.targetUserId) as { id: string } | undefined;

    if (existingSeat) {
      return { allocated: true, alreadySeated: true, seatId: existingSeat.id };
    }

    const countRow = db
      .prepare(`SELECT COUNT(*) AS used FROM seat_allocations WHERE workspace_id = ?`)
      .get(params.workspaceId) as { used: number };

    if (countRow.used >= sub.purchased_seats) {
      throw new BillingError(
        `All ${sub.purchased_seats} purchased seat(s) are currently allocated. Upgrade seats before adding another member.`,
        409,
        'SEAT_LIMIT_REACHED'
      );
    }

    const seatId = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO seat_allocations (id, workspace_id, subscription_id, user_id, allocated_by_user_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(seatId, params.workspaceId, sub.id, params.targetUserId, params.actorUserId, now);

    recordAuditEvent(db, {
      workspaceId: params.workspaceId,
      actorUserId: params.actorUserId,
      correlationId: params.correlationId,
      action: 'billing.seat_allocated',
      resourceType: 'seat_allocation',
      resourceId: seatId,
      outcome: 'success',
      metadata: { targetUserId: params.targetUserId },
    });

    return { allocated: true, alreadySeated: false, seatId };
  });
}

export function releaseWorkspaceSeat(
  db: DatabaseSync,
  params: {
    workspaceId: string;
    targetUserId: string;
    actorUserId: string;
    correlationId: string;
  }
) {
  return withTransaction(db, () => {
    const res = db
      .prepare(`DELETE FROM seat_allocations WHERE workspace_id = ? AND user_id = ?`)
      .run(params.workspaceId, params.targetUserId);
    if (res.changes === 0) {
      throw new BillingError('Seat allocation not found.', 404, 'SEAT_NOT_FOUND');
    }
    recordAuditEvent(db, {
      workspaceId: params.workspaceId,
      actorUserId: params.actorUserId,
      correlationId: params.correlationId,
      action: 'billing.seat_released',
      resourceType: 'seat_allocation',
      outcome: 'success',
      metadata: { targetUserId: params.targetUserId },
    });
    return { released: true };
  });
}
