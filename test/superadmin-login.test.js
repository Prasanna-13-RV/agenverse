import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readCredentials } from '../server/terminal-credentials.mjs';

test('super-admin login refuses piped credentials', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../superadmin-login.mjs', import.meta.url))], {
    input: 'not-an-email\nnot-a-password\n', encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /interactive terminal/);
  assert.doesNotMatch(result.stdout + result.stderr, /not-a-password/);
});

test('interactive password input is not echoed', async () => {
  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = () => {};
  let displayed = '';
  const output = new Writable({
    write(chunk, encoding, callback) { displayed += chunk.toString(); callback(); },
  });
  output.isTTY = true;
  const credentials = readCredentials(input, output);
  input.write('user@worldline.com\r');
  await new Promise((resolve) => setImmediate(resolve));
  const beforePassword = displayed;
  input.write('dummy-password-123\r');
  assert.deepEqual(await credentials, { email: 'user@worldline.com', password: 'dummy-password-123' });
  assert.match(displayed, /Firebase password \(hidden\)/);
  assert.equal(displayed.slice(beforePassword.length), '\n');
});
