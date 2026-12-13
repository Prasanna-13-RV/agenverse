import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TelegramBot, hashLinkCode } from '../server/telegram-bot.mjs';

const TOKEN = '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ_abc';
const CODE = 'abcdefghijklmnop1234';

function telegramApi() {
  const calls = [];
  let messageId = 100;
  const fetch = async (url, options) => {
    const method = url.split('/').pop();
    const body = options.body instanceof FormData ? Object.fromEntries(options.body) : JSON.parse(options.body);
    calls.push({ method, body });
    if (method === 'getUpdates') {
      await new Promise((resolve, reject) => {
        if (options.signal?.aborted) reject(new Error('aborted'));
        options.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    const result = method === 'getMe' ? { username: 'agen_bot' }
      : method === 'sendMessage' || method === 'sendPhoto' ? { message_id: ++messageId } : true;
    return { status: 200, json: async () => ({ ok: true, result }) };
  };
  return { calls, fetch, sent: () => calls.filter((call) => call.method === 'sendMessage') };
}

function fakeOffice() {
  const office = {
    data: { cabins: [{ id: 'one', name: 'Cabin One', status: 'idle' }], approvals: [], questions: [] },
    actions: [],
    listeners: new Set(),
    snapshot: () => office.data,
    onChange: (fn) => { office.listeners.add(fn); return () => office.listeners.delete(fn); },
    startPrompt: async (...args) => office.actions.push(['prompt', ...args]),
    decide: async (...args) => office.actions.push(['decide', ...args]),
    answer: async (...args) => office.actions.push(['answer', ...args]),
    lock: async () => office.actions.push(['lock']),
    awake: async () => office.actions.push(['awake']),
    off: async () => office.actions.push(['off']),
    photo: async () => `data:image/jpeg;base64,${Buffer.from('jpeg').toString('base64')}`,
    status: () => ({ relay: true, power: 'normal' }),
  };
  return office;
}

const message = (chatId, text, extra = {}) => ({ message: { chat: { id: chatId, type: 'private' }, text, ...extra } });
const callback = (chatId, data) => ({ callback_query: { id: 'cb', data, message: { chat: { id: chatId }, message_id: 7 } } });

async function makeBot(options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'agenverse-telegram-'));
  const api = telegramApi();
  const office = fakeOffice();
  let clock = 1_000_000;
  const bot = new TelegramBot({ token: TOKEN, office, storePath: join(dir, 'telegram.json'), fetch: api.fetch, now: () => clock, ...options });
  bot.username = 'agen_bot';
  return { bot, api, office, dir, advance: (ms) => { clock += ms; }, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test('rejects tokens that do not look like BotFather tokens', () => {
  assert.throws(() => new TelegramBot({ token: 'nope', office: fakeOffice() }), /BotFather/);
});

test('reports a blocked network, retries until Telegram is reachable, and stops on a rejected token', async (t) => {
  const api = telegramApi();
  let blocked = true;
  const states = [];
  const fetch = async (url, options) => {
    if (blocked) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE' } });
    return api.fetch(url, options);
  };
  const bot = new TelegramBot({ token: TOKEN, office: fakeOffice(), fetch, startRetryMs: 10, onChange: () => states.push(bot.state()) });
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  const running = bot.launch();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(bot.state(), 'unreachable');
  assert.throws(() => bot.allowLink('a'.repeat(64)), /cannot reach Telegram/);
  blocked = false;
  await running;
  assert.equal(bot.state(), 'ready');
  assert.deepEqual([...new Set(states)], ['unreachable', 'ready']);
  await bot.stop();

  const rejectedFetch = async () => ({ status: 401, json: async () => ({ ok: false, description: 'Unauthorized' }) });
  const rejected = new TelegramBot({ token: TOKEN, office: fakeOffice(), fetch: rejectedFetch, startRetryMs: 10 });
  await rejected.launch();
  assert.equal(rejected.state(), 'rejected');

  const stopped = new TelegramBot({ token: TOKEN, office: fakeOffice(), fetch: async () => { throw new TypeError('fetch failed'); }, startRetryMs: 60_000 });
  const waiting = stopped.launch();
  await new Promise((resolve) => setTimeout(resolve, 10));
  await stopped.stop();
  await waiting;
});

test('pairs a chat only with the matching, unexpired, single-use link code', async (t) => {
  const { bot, api, office, dir, advance, cleanup } = await makeBot();
  t.after(cleanup);
  await bot.handleUpdate(message(42, `/start ${CODE}`));
  assert.equal(bot.paired, false, 'no link was requested yet');

  bot.allowLink(hashLinkCode(CODE));
  await bot.handleUpdate(message(42, '/start wrongcode12345678'));
  assert.equal(bot.paired, false);

  await bot.handleUpdate(message(42, `/start ${CODE}`));
  assert.equal(bot.chatId, '42');
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'telegram.json'), 'utf8')), { chatId: '42' });
  assert.match(api.sent().at(-1).body.text, /Connected to AgenVerse/);

  await bot.handleUpdate(message(99, `/start ${CODE}`));
  assert.equal(bot.chatId, '42', 'the code is single-use');

  bot.allowLink(hashLinkCode(CODE));
  advance(11 * 60_000);
  await bot.handleUpdate(message(99, `/start ${CODE}`));
  assert.equal(bot.chatId, '42', 'expired codes are refused');

  await bot.handleUpdate(message(99, '/lock'));
  await bot.handleUpdate(callback(99, 'off:y'));
  assert.deepEqual(office.actions, [], 'other chats cannot control the laptop');
});

test('ignores group chats and loads the saved pairing on restart', async (t) => {
  const first = await makeBot();
  t.after(first.cleanup);
  first.bot.allowLink(hashLinkCode(CODE));
  await first.bot.handleUpdate({ message: { chat: { id: 5, type: 'group' }, text: `/start ${CODE}` } });
  assert.equal(first.bot.paired, false);
  await first.bot.handleUpdate(message(5, `/start ${CODE}`));
  const again = new TelegramBot({ token: TOKEN, office: fakeOffice(), storePath: first.bot.storePath, fetch: first.api.fetch });
  await again.loadPairing();
  assert.equal(again.chatId, '5');
});

test('runs owner commands: prompt, lock, awake, off confirmation and photo', async (t) => {
  const { bot, api, office, cleanup } = await makeBot({ chatId: '42' });
  t.after(cleanup);
  await bot.handleUpdate(message(42, '/prompt run the tests'));
  await bot.handleUpdate(message(42, 'fix the login bug'));
  await bot.handleUpdate(message(42, '/lock'));
  await bot.handleUpdate(message(42, '/awake'));
  await bot.handleUpdate(message(42, '/off'));
  assert.deepEqual(office.actions, [['prompt', 'one', 'run the tests'], ['prompt', 'one', 'fix the login bug'], ['lock'], ['awake']], '/off only asks first');
  assert.equal(api.sent().at(-1).body.reply_markup.inline_keyboard[0][0].callback_data, 'off:y');
  await bot.handleUpdate(callback(42, 'off:n'));
  assert.equal(office.actions.length, 4);
  await bot.handleUpdate(callback(42, 'off:y'));
  assert.deepEqual(office.actions.at(-1), ['off']);
  await bot.handleUpdate(message(42, '/photo'));
  const photo = api.calls.find((call) => call.method === 'sendPhoto');
  assert.equal(photo.body.chat_id, '42');
  assert.equal(photo.body.photo.type, 'image/jpeg');
  await bot.handleUpdate(message(42, '/status'));
  assert.match(api.sent().at(-1).body.text, /Cabin One/);
});

test('asks which cabin to use when there are several', async (t) => {
  const { bot, api, office, cleanup } = await makeBot({ chatId: '42' });
  t.after(cleanup);
  office.data.cabins.push({ id: 'two', name: 'Cabin Two', status: 'running' });
  await bot.handleUpdate(message(42, '/prompt write docs'));
  assert.deepEqual(office.actions, []);
  const buttons = api.sent().at(-1).body.reply_markup.inline_keyboard;
  assert.equal(buttons.length, 2);
  await bot.handleUpdate(callback(42, buttons[1][0].callback_data));
  assert.deepEqual(office.actions, [['prompt', 'two', 'write docs']]);
  await bot.handleUpdate(callback(42, buttons[0][0].callback_data));
  assert.equal(office.actions.length, 1, 'cabin buttons work once');
});

test('alerts only on new approvals, questions and finished tasks', async (t) => {
  const { bot, api, office, cleanup } = await makeBot({ chatId: '42' });
  t.after(cleanup);
  office.data.approvals = [{ id: 'old', cabinId: 'one', title: 'Old approval' }];
  await bot.checkAlerts(true);
  office.data.cabins[0] = { ...office.data.cabins[0], status: 'running', missionId: 'm1', request: 'run tests' };
  office.data.approvals = [{ id: 'old', cabinId: 'one', title: 'Old approval' }, { id: 'new', cabinId: 'one', role: 'Coder', risk: 'high', title: 'Run npm test', detail: 'npm test' }];
  office.data.questions = [{ id: 'q1', cabinId: 'one', question: 'Which branch?', choices: ['main', 'dev'] }];
  await bot.checkAlerts(false);
  const alerts = api.sent();
  assert.equal(alerts.length, 2, 'existing items are not re-sent');
  assert.match(alerts[0].body.text, /Approval needed[\s\S]*Run npm test/);

  await bot.handleUpdate(callback(42, alerts[0].body.reply_markup.inline_keyboard[0][0].callback_data));
  assert.deepEqual(office.actions.at(-1), ['decide', 'new', 'approve']);
  await bot.handleUpdate(callback(42, alerts[1].body.reply_markup.inline_keyboard[1][0].callback_data));
  assert.deepEqual(office.actions.at(-1), ['answer', 'q1', 'dev']);

  office.data.questions = [{ id: 'q2', cabinId: 'one', question: 'Anything else?' }];
  office.data.approvals = [];
  await bot.checkAlerts(false);
  const question = api.calls.filter((call) => call.method === 'sendMessage').at(-1);
  assert.match(question.body.text, /Anything else/);
  assert.ok(api.calls.some((call) => call.method === 'editMessageReplyMarkup' && call.body.message_id === 101), 'resolved alert buttons are removed');
  await bot.handleUpdate(message(42, 'yes, add tests', { reply_to_message: { message_id: 100 + api.sent().length } }));
  assert.deepEqual(office.actions.at(-1), ['answer', 'q2', 'yes, add tests']);

  office.data.cabins[0] = { ...office.data.cabins[0], status: 'completed', summary: 'All tests pass' };
  await bot.checkAlerts(false);
  assert.match(api.sent().at(-1).body.text, /Cabin One<\/b> finished[\s\S]*All tests pass/);
  const count = api.sent().length;
  await bot.checkAlerts(false);
  assert.equal(api.sent().length, count, 'finished alert is sent once');
});

test('start registers commands, polls and stops cleanly; unlink is blocked for a fixed chat', async (t) => {
  const { bot, api, office, cleanup } = await makeBot({ chatId: '42' });
  t.after(cleanup);
  await bot.start();
  assert.equal(bot.state(), 'paired');
  assert.ok(api.calls.some((call) => call.method === 'setMyCommands'));
  assert.equal(office.listeners.size, 1);
  await assert.rejects(bot.unlink(), /AGENVERSE_TELEGRAM_CHAT_ID/);
  await bot.stop();
  assert.equal(office.listeners.size, 0);
});
