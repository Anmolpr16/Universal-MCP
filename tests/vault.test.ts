import test from 'node:test';
import assert from 'node:assert/strict';
import { decryptSecret, encryptSecret, maskSecret, scrubAuditMetadata } from '../server/vault';

const TEST_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

test('encryptSecret and decryptSecret round-trip with envelope encryption', () => {
  const plaintext = 'test-provider-credential-99887766';
  const context = {
    workspaceId: 'ws-tenant-a',
    credentialId: 'cred-1',
    provider: 'Google Gemini',
  };

  const envelope = encryptSecret(plaintext, context, { masterKeyHex: TEST_MASTER_KEY });

  assert.equal(envelope.maskedHint, '••••7766');
  assert.equal(envelope.keyVersion, 1);
  assert.ok(!envelope.ciphertext.includes(plaintext));
  assert.ok(!envelope.wrappedDek.includes(plaintext));

  const decrypted = decryptSecret(envelope, context, { masterKeyHex: TEST_MASTER_KEY });
  assert.equal(decrypted, plaintext);
});

test('decryptSecret fails closed when workspaceId AAD does not match (cross-tenant AAD protection)', () => {
  const plaintext = 'test-provider-credential-11223344';
  const envelope = encryptSecret(
    plaintext,
    { workspaceId: 'ws-tenant-a', credentialId: 'cred-1', provider: 'OpenAI' },
    { masterKeyHex: TEST_MASTER_KEY }
  );

  assert.throws(() => {
    decryptSecret(
      envelope,
      { workspaceId: 'ws-tenant-b', credentialId: 'cred-1', provider: 'OpenAI' },
      { masterKeyHex: TEST_MASTER_KEY }
    );
  });
});

test('decryptSecret fails closed when ciphertext is tampered', () => {
  const envelope = encryptSecret(
    'test-secret-tamper-check',
    { workspaceId: 'ws-1', credentialId: 'cred-2', provider: 'GitHub' },
    { masterKeyHex: TEST_MASTER_KEY }
  );

  const tamperedBytes = Buffer.from(envelope.ciphertext, 'base64');
  tamperedBytes[0] = tamperedBytes[0] ^ 0xff;

  assert.throws(() => {
    decryptSecret(
      { ...envelope, ciphertext: tamperedBytes.toString('base64') },
      { workspaceId: 'ws-1', credentialId: 'cred-2', provider: 'GitHub' },
      { masterKeyHex: TEST_MASTER_KEY }
    );
  });
});

test('maskSecret never reveals prefix or full secret', () => {
  assert.equal(maskSecret('abc'), '••••');
  assert.equal(maskSecret('sk-live-secret-9876'), '••••9876');
});

test('scrubAuditMetadata redacts sensitive keys and explicit secret substrings', () => {
  const scrubbed = scrubAuditMetadata(
    {
      provider: 'Gemini',
      apiKey: 'should-be-redacted',
      nested: { note: 'contains my-super-secret-val inside text' },
    },
    ['my-super-secret-val']
  );

  assert.equal(scrubbed.apiKey, '[REDACTED]');
  assert.deepEqual(scrubbed.nested, { note: 'contains [REDACTED] inside text' });
});
