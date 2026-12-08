import crypto from 'node:crypto';

export interface KeyMetadata {
  version: number;
  state: 'active' | 'retired' | 'compromised';
  algorithm: 'AES-256-GCM' | 'CHACHA20-POLY1305';
  createdAt: string;
  rotatedAt?: string;
  compromisedAt?: string;
  keyFingerprintSha256: string;
}

export interface EscrowPackage {
  formatVersion: 'marco-polit-escrow-v1';
  createdAt: string;
  salt: string;
  iterations: number;
  iv: string;
  authTag: string;
  ciphertext: string;
  checksumSha256: string;
  exportedBy: string;
  containedVersions: number[];
}

export interface KmsOperatorAuth {
  userId: string;
  isOperator: boolean;
}

export class KmsAuthorizationError extends Error {
  readonly statusCode = 403;
  readonly code = 'KMS_UNAUTHORIZED';

  constructor(message = 'Unauthorized KMS operation: requires platform operator authorization.') {
    super(message);
    this.name = 'KmsAuthorizationError';
  }
}

export class KmsCompromisedKeyError extends Error {
  readonly statusCode = 422;
  readonly code = 'KMS_KEY_COMPROMISED';

  constructor(version: number) {
    super(`Key version ${version} is marked as COMPROMISED and cannot be used for encryption or decryption.`);
    this.name = 'KmsCompromisedKeyError';
  }
}

export interface KmsProvider {
  getActiveKeyVersion(): number;
  getKeyMetadata(): KeyMetadata[];
  deriveKek(keyVersion: number, workspaceId: string): Buffer;
  rotateMasterKey(auth: KmsOperatorAuth): Promise<{ newVersion: number }>;
  exportEscrowBundle(passphrase: string, auth: KmsOperatorAuth): Promise<string>;
  restoreEscrowBundle(bundleJson: string, passphrase: string, auth: KmsOperatorAuth): Promise<{ restoredVersions: number[] }>;
  markKeyCompromised(version: number, auth: KmsOperatorAuth): Promise<void>;
}

export class ManagedKmsService implements KmsProvider {
  private activeVersion = 1;
  private readonly masterKeys = new Map<number, Buffer>();
  private readonly metadata = new Map<number, KeyMetadata>();

  constructor(initialMasterKeyHex?: string) {
    const rawKey = this.resolveInitialKey(initialMasterKeyHex);
    this.masterKeys.set(1, rawKey);
    this.metadata.set(1, {
      version: 1,
      state: 'active',
      algorithm: 'AES-256-GCM',
      createdAt: new Date().toISOString(),
      keyFingerprintSha256: crypto.createHash('sha256').update(rawKey).digest('hex').slice(0, 16),
    });
  }

  private resolveInitialKey(overrideHex?: string): Buffer {
    const source = overrideHex || process.env.ONE_VAULT_MASTER_KEY || process.env.KMS_MASTER_KEY;
    if (source && source.trim().length > 0) {
      const clean = source.trim();
      if (/^[0-9a-fA-F]{64}$/.test(clean)) {
        return Buffer.from(clean, 'hex');
      }
      return crypto.createHash('sha256').update(clean, 'utf8').digest();
    }
    return crypto.randomBytes(32);
  }

  private assertOperator(auth: KmsOperatorAuth): void {
    if (!auth || !auth.isOperator) {
      throw new KmsAuthorizationError();
    }
  }

  getActiveKeyVersion(): number {
    return this.activeVersion;
  }

  getKeyMetadata(): KeyMetadata[] {
    return Array.from(this.metadata.values()).sort((a, b) => a.version - b.version);
  }

  deriveKek(keyVersion: number, workspaceId: string): Buffer {
    const meta = this.metadata.get(keyVersion);
    if (!meta) {
      throw new Error(`KMS key version ${keyVersion} not found.`);
    }
    if (meta.state === 'compromised') {
      throw new KmsCompromisedKeyError(keyVersion);
    }
    const masterKey = this.masterKeys.get(keyVersion);
    if (!masterKey) {
      throw new Error(`KMS key material for version ${keyVersion} is unavailable.`);
    }

    const info = Buffer.from(`marco-polit-vault-kek:v${keyVersion}:${workspaceId}`, 'utf8');
    const salt = Buffer.from('marco-polit-platform-kms-v2', 'utf8');
    const derived = crypto.hkdfSync('sha256', masterKey, salt, info, 32);
    return Buffer.from(derived);
  }

  async rotateMasterKey(auth: KmsOperatorAuth): Promise<{ newVersion: number }> {
    this.assertOperator(auth);

    const oldVersion = this.activeVersion;
    const oldMeta = this.metadata.get(oldVersion);
    if (oldMeta && oldMeta.state === 'active') {
      oldMeta.state = 'retired';
      oldMeta.rotatedAt = new Date().toISOString();
    }

    const newVersion = oldVersion + 1;
    const newKey = crypto.randomBytes(32);

    this.masterKeys.set(newVersion, newKey);
    this.metadata.set(newVersion, {
      version: newVersion,
      state: 'active',
      algorithm: 'AES-256-GCM',
      createdAt: new Date().toISOString(),
      keyFingerprintSha256: crypto.createHash('sha256').update(newKey).digest('hex').slice(0, 16),
    });

    this.activeVersion = newVersion;
    return { newVersion };
  }

  async markKeyCompromised(version: number, auth: KmsOperatorAuth): Promise<void> {
    this.assertOperator(auth);

    const meta = this.metadata.get(version);
    if (!meta) {
      throw new Error(`Key version ${version} does not exist.`);
    }
    meta.state = 'compromised';
    meta.compromisedAt = new Date().toISOString();

    // If active version was compromised, immediately rotate
    if (this.activeVersion === version) {
      await this.rotateMasterKey(auth);
    }
  }

  async exportEscrowBundle(passphrase: string, auth: KmsOperatorAuth): Promise<string> {
    this.assertOperator(auth);
    if (!passphrase || passphrase.length < 16) {
      throw new Error('KMS Escrow Passphrase must be at least 16 characters long.');
    }

    // Export non-compromised key material
    const payload: Record<string, string> = {};
    const containedVersions: number[] = [];
    for (const [v, key] of this.masterKeys.entries()) {
      payload[String(v)] = key.toString('hex');
      containedVersions.push(v);
    }

    const serialized = JSON.stringify(payload);
    const salt = crypto.randomBytes(16);
    const iterations = 100000;
    const derivedKey = crypto.pbkdf2Sync(passphrase, salt, iterations, 32, 'sha256');

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', derivedKey, iv);
    const aad = Buffer.from('marco-polit-kms-escrow-v1', 'utf8');
    cipher.setAAD(aad);

    const ciphertext = Buffer.concat([cipher.update(serialized, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const checksumSha256 = crypto
      .createHash('sha256')
      .update(ciphertext)
      .digest('hex');

    const bundle: EscrowPackage = {
      formatVersion: 'marco-polit-escrow-v1',
      createdAt: new Date().toISOString(),
      salt: salt.toString('hex'),
      iterations,
      iv: iv.toString('hex'),
      authTag: authTag.toString('hex'),
      ciphertext: ciphertext.toString('base64'),
      checksumSha256,
      exportedBy: auth.userId,
      containedVersions,
    };

    return JSON.stringify(bundle, null, 2);
  }

  async restoreEscrowBundle(
    bundleJson: string,
    passphrase: string,
    auth: KmsOperatorAuth
  ): Promise<{ restoredVersions: number[] }> {
    this.assertOperator(auth);

    let bundle: EscrowPackage;
    try {
      bundle = JSON.parse(bundleJson) as EscrowPackage;
    } catch {
      throw new Error('Invalid JSON format for KMS escrow package.');
    }

    if (bundle.formatVersion !== 'marco-polit-escrow-v1') {
      throw new Error(`Unsupported escrow format version: ${bundle.formatVersion}`);
    }

    const ciphertextBuf = Buffer.from(bundle.ciphertext, 'base64');
    const computedChecksum = crypto.createHash('sha256').update(ciphertextBuf).digest('hex');
    if (computedChecksum !== bundle.checksumSha256) {
      throw new Error('KMS escrow package integrity check failed: Checksum mismatch.');
    }

    const salt = Buffer.from(bundle.salt, 'hex');
    const derivedKey = crypto.pbkdf2Sync(passphrase, salt, bundle.iterations, 32, 'sha256');

    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      derivedKey,
      Buffer.from(bundle.iv, 'hex')
    );
    decipher.setAAD(Buffer.from('marco-polit-kms-escrow-v1', 'utf8'));
    decipher.setAuthTag(Buffer.from(bundle.authTag, 'hex'));

    let decryptedStr: string;
    try {
      decryptedStr = Buffer.concat([decipher.update(ciphertextBuf), decipher.final()]).toString('utf8');
    } catch {
      throw new Error('Failed to decrypt KMS escrow bundle: Invalid passphrase or corrupted package.');
    }

    const keyMap = JSON.parse(decryptedStr) as Record<string, string>;
    const restoredVersions: number[] = [];

    for (const [vStr, hexKey] of Object.entries(keyMap)) {
      const v = Number(vStr);
      const keyBuf = Buffer.from(hexKey, 'hex');
      this.masterKeys.set(v, keyBuf);
      if (!this.metadata.has(v)) {
        this.metadata.set(v, {
          version: v,
          state: v === this.activeVersion ? 'active' : 'retired',
          algorithm: 'AES-256-GCM',
          createdAt: new Date().toISOString(),
          keyFingerprintSha256: crypto.createHash('sha256').update(keyBuf).digest('hex').slice(0, 16),
        });
      }
      restoredVersions.push(v);
    }

    return { restoredVersions };
  }
}

// Global default singleton instance
export const defaultKms = new ManagedKmsService();
