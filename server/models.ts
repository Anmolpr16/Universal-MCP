import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { DatabaseSync } from 'node:sqlite';
import { validateOutboundUrl } from './egress-guard';
import { decryptSecret } from './vault';

export type ModelProviderId = 'gemini' | 'openai' | 'anthropic' | 'custom_openai';

export interface ProviderHealthState {
  provider: ModelProviderId;
  circuit: 'closed' | 'open' | 'half_open';
  consecutiveFailures: number;
  lastError: string | null;
  openedAt: number | null;
  totalCalls: number;
  totalFailures: number;
}

const CIRCUIT_THRESHOLD = 3;
const CIRCUIT_RESET_MS = 30_000;

const providerStates = new Map<ModelProviderId, ProviderHealthState>();

function getCircuitState(provider: ModelProviderId): ProviderHealthState {
  let state = providerStates.get(provider);
  if (!state) {
    state = {
      provider,
      circuit: 'closed',
      consecutiveFailures: 0,
      lastError: null,
      openedAt: null,
      totalCalls: 0,
      totalFailures: 0,
    };
    providerStates.set(provider, state);
  }
  if (state.circuit === 'open' && state.openedAt && Date.now() - state.openedAt >= CIRCUIT_RESET_MS) {
    state.circuit = 'half_open';
  }
  return state;
}

export function getAllProviderHealth(): ProviderHealthState[] {
  const providers: ModelProviderId[] = ['gemini', 'openai', 'anthropic', 'custom_openai'];
  return providers.map((p) => ({ ...getCircuitState(p) }));
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withProviderResilience<T>(
  provider: ModelProviderId,
  fn: () => Promise<T>,
  options?: { maxRetries?: number }
): Promise<T> {
  const state = getCircuitState(provider);
  if (state.circuit === 'open') {
    throw new Error(`Provider '${provider}' circuit breaker is temporarily open due to upstream errors.`);
  }

  state.totalCalls += 1;
  const maxRetries = options?.maxRetries ?? 2;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const result = await fn();
      state.circuit = 'closed';
      state.consecutiveFailures = 0;
      state.openedAt = null;
      state.lastError = null;
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Upstream provider error';
      const retryable = /429|5\d\d|timeout|ECONNRESET|ETIMEDOUT/i.test(message);

      if (retryable && attempt < maxRetries) {
        const jitter = Math.floor(Math.random() * 120);
        await sleep(250 * 2 ** attempt + jitter);
        continue;
      }

      state.totalFailures += 1;
      state.consecutiveFailures += 1;
      state.lastError = message.slice(0, 200);
      if (state.consecutiveFailures >= CIRCUIT_THRESHOLD) {
        state.circuit = 'open';
        state.openedAt = Date.now();
      }
      throw err;
    }
  }

  throw new Error('Provider execution failed');
}

export const SUPPORTED_MODEL_CATALOGUE: Array<{
  provider: ModelProviderId;
  label: string;
  models: string[];
  requiresUserKey: boolean;
  notes: string;
}> = [
  {
    provider: 'gemini',
    label: 'Google Gemini',
    models: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
    requiresUserKey: false,
    notes: 'Uses workspace Vault Gemini key if attached, or server GEMINI_API_KEY when configured.',
  },
  {
    provider: 'openai',
    label: 'OpenAI',
    models: ['gpt-4.1-mini', 'gpt-4.1', 'o4-mini'],
    requiresUserKey: true,
    notes: 'Requires an active OpenAI API key encrypted inside MARCO-POLIT Vault.',
  },
  {
    provider: 'anthropic',
    label: 'Anthropic Claude',
    models: ['claude-sonnet-4-20250514', 'claude-3-5-haiku-latest'],
    requiresUserKey: true,
    notes: 'Requires an active Anthropic API key encrypted inside MARCO-POLIT Vault.',
  },
  {
    provider: 'custom_openai',
    label: 'Custom OpenAI-Compatible Endpoint',
    models: ['custom-model'],
    requiresUserKey: true,
    notes: 'Connects to a verified HTTPS OpenAI-compatible inference URL (SSRF-guarded).',
  },
];

function resolveAuthorizedVaultSecret(
  db: DatabaseSync,
  params: { workspaceId: string; userId: string; credentialId: string }
): string {
  const row = db
    .prepare(
      `SELECT id, workspace_id, owner_user_id, scope, provider, status,
              ciphertext, iv, auth_tag, wrapped_dek, dek_iv, dek_auth_tag, key_version
       FROM vault_credentials
       WHERE id = ? AND workspace_id = ?`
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

  if (!row || row.status !== 'active') {
    throw new Error('Configured credential is missing or revoked.');
  }
  if (row.scope === 'personal' && row.owner_user_id !== params.userId) {
    throw new Error('Cannot access another member personal credential.');
  }

  return decryptSecret(
    {
      ciphertext: row.ciphertext,
      iv: row.iv,
      authTag: row.auth_tag,
      wrappedDek: row.wrapped_dek,
      dekIv: row.dek_iv,
      dekAuthTag: row.dek_auth_tag,
      keyVersion: row.key_version,
    },
    { workspaceId: row.workspace_id, credentialId: row.id, provider: row.provider }
  );
}

export async function runModelCompletion(
  db: DatabaseSync,
  params: {
    workspaceId: string;
    userId: string;
    provider: ModelProviderId;
    modelId: string;
    credentialId?: string | null;
    endpointUrl?: string | null;
    systemInstruction?: string;
    prompt: string;
  }
): Promise<{ text: string; provider: ModelProviderId; modelId: string; latencyMs: number }> {
  const start = Date.now();
  let apiKey: string | null = null;

  try {
    if (params.credentialId) {
      apiKey = resolveAuthorizedVaultSecret(db, {
        workspaceId: params.workspaceId,
        userId: params.userId,
        credentialId: params.credentialId,
      });
    } else if (params.provider === 'gemini') {
      apiKey = process.env.GEMINI_API_KEY ?? null;
    }

    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      throw new Error(
        `No active API key is available for '${params.provider}'. Attach a credential from MARCO-POLIT Vault or configure GEMINI_API_KEY.`
      );
    }

    const resultText = await withProviderResilience(params.provider, async () => {
      if (params.provider === 'gemini') {
        const ai = new GoogleGenAI({
          apiKey: apiKey!,
          httpOptions: {
            headers: { 'User-Agent': 'aistudio-build' },
          },
        });
        const response = await ai.models.generateContent({
          model: params.modelId || 'gemini-4-hydrogen',
          contents: params.prompt,
          config: {
            systemInstruction:
              params.systemInstruction ||
              'You are MARCO-POLIT Intelligence. Never ask for or output secrets, and note that any tool actions must be approved by the backend.',
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });
        return response.text ?? '';
      }

      if (params.provider === 'openai' || params.provider === 'custom_openai') {
        const url =
          params.provider === 'custom_openai'
            ? (await validateOutboundUrl(params.endpointUrl ?? '')).toString()
            : 'https://api.openai.com/v1/chat/completions';

        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey!}`,
          },
          body: JSON.stringify({
            model: params.modelId,
            messages: [
              ...(params.systemInstruction
                ? [{ role: 'system', content: params.systemInstruction }]
                : []),
              { role: 'user', content: params.prompt },
            ],
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        });

        if (!res.ok) {
          throw new Error(`OpenAI upstream error (${res.status})`);
        }
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        return json.choices?.[0]?.message?.content ?? '';
      }

      if (params.provider === 'anthropic') {
        const res = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey!,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: params.modelId,
            max_tokens: 1024,
            ...(params.systemInstruction ? { system: params.systemInstruction } : {}),
            messages: [{ role: 'user', content: params.prompt }],
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) {
          throw new Error(`Anthropic upstream error (${res.status})`);
        }
        const json = (await res.json()) as {
          content?: Array<{ type: string; text?: string }>;
        };
        return json.content?.find((c) => c.type === 'text')?.text ?? '';
      }

      throw new Error(`Unsupported model provider '${params.provider}'.`);
    });

    return {
      text: resultText,
      provider: params.provider,
      modelId: params.modelId,
      latencyMs: Date.now() - start,
    };
  } finally {
    apiKey = null;
  }
}
