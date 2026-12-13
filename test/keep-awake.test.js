import assert from 'node:assert/strict';
import test from 'node:test';
import { activeRemoteSession, KeepAwake, sleepRequested } from '../server/keep-awake.mjs';

const now = 1_000_000_000;
const time = (value) => ({ toMillis: () => value });
const session = (overrides = {}) => ({
  enabled: true, sleep: false, instanceId: 'laptop', sessionId: 'session', startedAt: time(now - 1000),
  updatedAt: time(now - 1000), ...overrides,
});
const offRequest = (overrides = {}) => session({ enabled: false, sleep: true, updatedAt: time(now - 500), ...overrides });
const fakeRequest = (counts) => () => { counts.started += 1; return { ready: Promise.resolve(), stop: () => { counts.stopped += 1; }, onExit: () => {} }; };

test('sessions for this laptop stay active until Off or the eight-hour cap', () => {
  assert.equal(activeRemoteSession(session(), 'laptop', now), true);
  assert.equal(activeRemoteSession(session({ startedAt: time(now - 7 * 60 * 60_000) }), 'laptop', now), true);
  for (const data of [
    session({ enabled: false }),
    session({ sleep: true }),
    session({ instanceId: 'other' }),
    session({ startedAt: time(now + 1) }),
    session({ startedAt: time(now - 8 * 60 * 60_000) }),
  ]) assert.equal(activeRemoteSession(data, 'laptop', now), false);
});

test('only a fresh Off for this laptop requests sleep', () => {
  assert.equal(sleepRequested(offRequest(), 'laptop', now), true);
  for (const data of [
    offRequest({ instanceId: 'other' }),
    offRequest({ updatedAt: time(now - 3 * 60_000) }),
    offRequest({ enabled: true }),
    offRequest({ sleep: false }),
  ]) assert.equal(sleepRequested(data, 'laptop', now), false);
});

test('Off releases the wake request and sleeps the laptop once', async () => {
  const counts = { started: 0, stopped: 0 };
  let slept = 0;
  const controller = new KeepAwake({
    instanceId: 'laptop', now: () => now, sleepDelay: 0, createRequest: fakeRequest(counts),
    sleep: async () => { slept += 1; return 'SLEPT'; },
  });
  await controller.update(session());
  assert.equal(controller.status, 'active');
  await controller.update(offRequest());
  assert.equal(counts.stopped, 1);
  assert.equal(slept, 1);
  assert.equal(controller.status, 'inactive');
  await controller.refresh();
  assert.equal(slept, 1);
  await controller.stop();
});

test('stale or foreign Off commands never sleep the laptop', async () => {
  let slept = 0;
  const controller = new KeepAwake({ instanceId: 'laptop', now: () => now, sleepDelay: 0, sleep: async () => { slept += 1; } });
  await controller.update(offRequest({ updatedAt: time(now - 10 * 60_000) }));
  await controller.update(offRequest({ instanceId: 'previous-run', sessionId: 'other' }));
  assert.equal(slept, 0);
  assert.equal(controller.status, 'inactive');
  await controller.stop();
});

test('a failed sleep reports an error', async () => {
  const controller = new KeepAwake({ instanceId: 'laptop', now: () => now, sleepDelay: 0, sleep: async () => { throw new Error('sleep blocked'); } });
  await controller.update(offRequest());
  assert.equal(controller.status, 'error');
  assert.equal(controller.error, 'sleep blocked');
  await controller.refresh();
  assert.equal(controller.status, 'error');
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