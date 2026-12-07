import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { protectForCurrentUser, SecretStore } from '../server/secret-store.mjs';
import { normalizeProviderConfig } from '../server/provider-service.mjs';

test('credential storage persists only protected values and never returns its contents from has', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'agenverse-secret-test-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const transform = async (value, operation) => operation === 'protect'
    ? Buffer.from(value, 'utf8').toString('base64')
    : Buffer.from(value, 'base64').toString('utf8');
  const store = new SecretStore({ directory, transform });
  const secret = 'sample-not-a-real-credential';

  await store.set('librechat-api-key', secret);
  const stored = await readFile(join(directory, 'credentials.json'), 'utf8');

  assert.equal(await store.has('librechat-api-key'), true);
  assert.equal(await store.get('librechat-api-key'), secret);
  assert.equal(stored.includes(secret), false);
  await store.delete('librechat-api-key');
  assert.equal(await store.has('librechat-api-key'), false);
});

test('Windows DPAPI protection restores the original credential text', {
  skip: process.platform !== 'win32' && 'Windows DPAPI is available only on Windows.',
}, async () => {
  const secret = 'agenverse-dpapi-test-only';
  const protectedValue = await protectForCurrentUser(secret, 'protect');

  assert.notEqual(protectedValue, secret);
  assert.equal(await protectForCurrentUser(protectedValue, 'unprotect'), secret);
});

test('LibreChat settings reject non-HTTP URLs and embedded credentials', () => {
  assert.throws(() => normalizeProviderConfig({ libreChatEndpoint: 'file:///private' }), /HTTP\(S\)/);
  assert.throws(() => normalizeProviderConfig({ libreChatEndpoint: 'https://user:pass@example.test' }), /embedded credentials/);
  assert.deepEqual(normalizeProviderConfig({ libreChatEndpoint: 'http://localhost:3080', libreChatAgentName: 'Writer' }), {
    libreChatEndpoint: 'http://localhost:3080',
    libreChatAgentName: 'Writer',
  });
});
