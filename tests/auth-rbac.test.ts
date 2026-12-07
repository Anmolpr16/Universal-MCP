import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hashPassword,
  validateEmail,
  validatePasswordStrength,
  verifyPassword,
} from '../server/auth-crypto';
import { canAssignRole, canManageMember, hasPermission } from '../server/rbac';

test('scrypt password hashing verifies matching password and rejects wrong password', () => {
  const { hash, salt } = hashPassword('StrongPass#2026');
  assert.equal(verifyPassword('StrongPass#2026', hash, salt), true);
  assert.equal(verifyPassword('WrongPass#2026', hash, salt), false);
});

test('password strength validation enforces minimum complexity', () => {
  assert.ok(validatePasswordStrength('short1A'));
  assert.ok(validatePasswordStrength('alllowercase123'));
  assert.ok(validatePasswordStrength('ALLUPPERCASE123'));
  assert.ok(validatePasswordStrength('NoNumbersHereAtAll'));
  assert.equal(validatePasswordStrength('ValidPassword#99'), null);
});

test('email validation normalizes case and rejects malformed inputs', () => {
  assert.equal(validateEmail('  Alice@Example.COM '), 'alice@example.com');
  assert.equal(validateEmail('not-an-email'), null);
});

test('RBAC prevents privilege escalation and enforces role boundaries', () => {
  assert.equal(hasPermission('viewer', 'vault:read_meta'), true);
  assert.equal(hasPermission('viewer', 'vault:write_personal'), false);
  assert.equal(hasPermission('member', 'vault:write_personal'), true);
  assert.equal(hasPermission('member', 'vault:write_shared'), false);
  assert.equal(hasPermission('member', 'members:invite'), false);
  assert.equal(hasPermission('org_admin', 'vault:write_shared'), true);

  // Admins cannot manage or remove workspace_owner or elevate someone to workspace_owner
  assert.equal(canManageMember('org_admin', 'workspace_owner'), false);
  assert.equal(canAssignRole('org_admin', 'workspace_owner'), false);
  assert.equal(canAssignRole('org_admin', 'developer'), true);
  assert.equal(canAssignRole('member', 'viewer'), false);
});
