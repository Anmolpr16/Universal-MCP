import crypto from 'node:crypto';
import { defaultKms, type KmsProvider } from './kms';

export interface VaultContext {
  workspaceId: string;
  credentialId: string;
  provider: string;
}

export interface EncryptedEnvelope {
  maskedHint: string;
  ciphertext: string;
  iv: string;
  authTag: string;
  wrappedDek: string;
  dekIv: string;
  dekAuthTag: string;
  keyVersion: number;
}

let volatileDevMasterKey: Buffer | null = null;

function resolveMasterKey(overrideHex?: string): Buffer {
  const source = overrideHex ?? process.env.ONE_VAULT_MASTER_KEY ?? process.env.KMS_MASTER_KEY;
  if (source && source.trim().length > 0) {
    const clean = source.trim();
    if (/^[0-9a-fA-F]{64}$/.test(clean)) {
      return Buffer.from(clean, 'hex');
    }
    return crypto.createHash('sha256').update(clean, 'utf8').digest();
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('ONE_VAULT_MASTER_KEY / KMS_MASTER_KEY is required in production');
  }
  if (!volatileDevMasterKey) {
    volatileDevMasterKey = crypto.randomBytes(32);
  }
  return volatileDevMasterKey;
}

function deriveKek(masterKey: Buffer, keyVersion: number, workspaceId: string): Buffer {
  const info = Buffer.from(`marco-polit-vault-kek:v${keyVersion}:${workspaceId}`, 'utf8');
  const salt = Buffer.from('marco-polit-platform-vault-v1', 'utf8');
  const derived = crypto.hkdfSync('sha256', masterKey, salt, info, 32);
  return Buffer.from(derived);
}

function getKekForContext(
  keyVersion: number,
  workspaceId: string,
  options?: { masterKeyHex?: string; kms?: KmsProvider }
): Buffer {
  if (options?.kms) {
    return options.kms.deriveKek(keyVersion, workspaceId);
  }
  if (options?.masterKeyHex) {
    const masterKey = resolveMasterKey(options.masterKeyHex);
    return deriveKek(masterKey, keyVersion, workspaceId);
  }
  try {
    return defaultKms.deriveKek(keyVersion, workspaceId);
  } catch {
    const masterKey = resolveMasterKey();
    return deriveKek(masterKey, keyVersion, workspaceId);
  }
}

function buildAad(context: VaultContext): Buffer {
  return Buffer.from(`${context.workspaceId}:${context.credentialId}:${context.provider}`, 'utf8');
}

export function maskSecret(plaintext: string): string {
  const trimmed = plaintext.trim();
  if (trimmed.length <= 4) {
    return '••••';
  }
  return `••••${trimmed.slice(-4)}`;
}

export function encryptSecret(
  plaintext: string,
  context: VaultContext,
  options?: { masterKeyHex?: string; keyVersion?: number; kms?: KmsProvider }
): EncryptedEnvelope {
  if (!plaintext || plaintext.trim().length < 4) {
    throw new Error('Credential secret must be at least 4 characters');
  }
  const keyVersion = options?.keyVersion ?? options?.kms?.getActiveKeyVersion() ?? 1;
  const kek = getKekForContext(keyVersion, context.workspaceId, options);
  const dek = crypto.randomBytes(32);
  const aad = buildAad(context);

  try {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', dek, iv);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const dekIv = crypto.randomBytes(12);
    const wrapCipher = crypto.createCipheriv('aes-256-gcm', kek, dekIv);
    wrapCipher.setAAD(aad);
    const wrappedDek = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()]);
    const dekAuthTag = wrapCipher.getAuthTag();

    return {
      maskedHint: maskSecret(plaintext),
      ciphertext: ciphertext.toString('base64'),
      iv: iv.toString('base64'),
      authTag: authTag.toString('base64'),
      wrappedDek: wrappedDek.toString('base64'),
      dekIv: dekIv.toString('base64'),
      dekAuthTag: dekAuthTag.toString('base64'),
      keyVersion,
    };
  } finally {
    dek.fill(0);
    kek.fill(0);
  }
}

export function decryptSecret(
  envelope: Omit<EncryptedEnvelope, 'maskedHint'>,
  context: VaultContext,
  options?: { masterKeyHex?: string; kms?: KmsProvider }
): string {
  const kek = getKekForContext(envelope.keyVersion, context.workspaceId, options);
  const aad = buildAad(context);
  let dek: Buffer | null = null;

  try {
    const unwrapDecipher = crypto.createDecipheriv(
      'aes-256-gcm',
      kek,
      Buffer.from(envelope.dekIv, 'base64')
    );
    unwrapDecipher.setAAD(aad);
    unwrapDecipher.setAuthTag(Buffer.from(envelope.dekAuthTag, 'base64'));
    dek = Buffer.concat([
      unwrapDecipher.update(Buffer.from(envelope.wrappedDek, 'base64')),
      unwrapDecipher.final(),
    ]);

    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      dek,
      Buffer.from(envelope.iv, 'base64')
    );
    decipher.setAAD(aad);
    decipher.setAuthTag(Buffer.from(envelope.authTag, 'base64'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
      decipher.final(),
    ]);
    return plaintext.toString('utf8');
  } finally {
    if (dek) {
      dek.fill(0);
    }
    kek.fill(0);
  }
}

/**
 * Re-wraps an existing encrypted envelope under a new KEK key version.
 * Does not decrypt or expose the underlying secret plaintext.
 */
export function rewrapSecretEnvelope(
  envelope: EncryptedEnvelope,
  context: VaultContext,
  targetKeyVersion: number,
  options?: { kms?: KmsProvider; masterKeyHex?: string }
): EncryptedEnvelope {
  const oldKek = getKekForContext(envelope.keyVersion, context.workspaceId, options);
  const newKek = getKekForContext(targetKeyVersion, context.workspaceId, options);
  const aad = buildAad(context);
  let dek: Buffer | null = null;

  try {
    // 1. Unwrap DEK with old KEK
    const unwrapDecipher = crypto.createDecipheriv(
      'aes-256-gcm',
      oldKek,
      Buffer.from(envelope.dekIv, 'base64')
    );
    unwrapDecipher.setAAD(aad);
    unwrapDecipher.setAuthTag(Buffer.from(envelope.dekAuthTag, 'base64'));
    dek = Buffer.concat([
      unwrapDecipher.update(Buffer.from(envelope.wrappedDek, 'base64')),
      unwrapDecipher.final(),
    ]);

    // 2. Wrap DEK with new KEK using fresh IV
    const newDekIv = crypto.randomBytes(12);
    const wrapCipher = crypto.createCipheriv('aes-256-gcm', newKek, newDekIv);
    wrapCipher.setAAD(aad);
    const newWrappedDek = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()]);
    const newDekAuthTag = wrapCipher.getAuthTag();

    return {
      ...envelope,
      wrappedDek: newWrappedDek.toString('base64'),
      dekIv: newDekIv.toString('base64'),
      dekAuthTag: newDekAuthTag.toString('base64'),
      keyVersion: targetKeyVersion,
    };
  } finally {
    if (dek) {
      dek.fill(0);
    }
    oldKek.fill(0);
    newKek.fill(0);
  }
}

const SENSITIVE_KEYS = new Set([
  'secret',
  'apiKey',
  'api_key',
  'token',
  'password',
  'passwordHash',
  'password_hash',
  'ciphertext',
  'wrappedDek',
  'wrapped_dek',
  'authorization',
]);

export function scrubAuditMetadata(
  input: Record<string, unknown>,
  forbiddenValues: string[] = []
): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (SENSITIVE_KEYS.has(key)) {
      output[key] = '[REDACTED]';
      continue;
    }
    if (typeof value === 'string') {
      let clean = value;
      for (const secret of forbiddenValues) {
        if (secret && secret.length >= 4 && clean.includes(secret)) {
          clean = clean.split(secret).join('[REDACTED]');
        }
      }
      output[key] = clean;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      output[key] = scrubAuditMetadata(value as Record<string, unknown>, forbiddenValues);
    } else {
      output[key] = value;
    }
  }
  return output;
}
