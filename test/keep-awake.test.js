import assert from 'node:assert/strict';
import test from 'node:test';
import { activeRemoteSession, KeepAwake } from '../server/keep-awake.mjs';

const now = 1_000_000_000;
const time = (value) => ({ toMillis: () => value });
const session = (overrides = {}) => ({
  enabled: true, instanceId: 'laptop', sessionId: 'session', startedAt: time(now - 1000),
  heartbeatAt: time(now - 1000), graceMinutes: 2, ...overrides,
});

test('only fresh, bounded sessions for this laptop are active', () => {
  assert.equal(activeRemoteSession(session(), 'laptop', now), true);
  for (const data of [
    session({ enabled: false }),
    session({ instanceId: 'other' }),
    session({ heartbeatAt: time(now - 120_000) }),
    session({ heartbeatAt: time(now + 1) }),
    session({ startedAt: time(now - 8 * 60 * 60_000) }),
    session({ graceMinutes: 11 }),
  ]) assert.equal(activeRemoteSession(data, 'laptop', now), false);
  assert.equal(activeRemoteSession(session({ startedAt: time(now - 121_000), heartbeatAt: time(now - 120_000), graceMinutes: 3 }), 'laptop', now), true);
});

test('keep-awake starts for a fresh session and stops after the grace period', async () => {
  let clock = now;
  let started = 0;
  let stopped = 0;
  const controller = new KeepAwake({
    instanceId: 'laptop', now: () => clock,
    createRequest: () => { started += 1; return { ready: Promise.resolve(), stop: () => { stopped += 1; }, onExit: () => {} }; },
  });
  await controller.update(session());
  assert.equal(controller.status, 'active');
  await controller.refresh();
  assert.equal(started, 1);
  clock += 120_000;
  await controller.refresh();
  assert.equal(controller.status, 'inactive');
  assert.equal(stopped, 1);
  await controller.stop();
});

test('failed requests report an error and do not retry until a new session', async () => {
  let attempts = 0;
  const controller = new KeepAwake({
    instanceId: 'laptop', now: () => now,
    createRequest: () => { attempts += 1; throw new Error('blocked by policy'); },
  });
  await controller.update(session());
  assert.equal(controller.status, 'error');
  assert.equal(controller.error, 'blocked by policy');
  await controller.refresh();
  assert.equal(attempts, 1);
  await controller.update(session({ sessionId: 'new-session' }));
  assert.equal(attempts, 2);
  await controller.stop();
});
