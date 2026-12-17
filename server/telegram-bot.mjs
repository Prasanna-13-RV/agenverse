import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { outcomeLine } from './push-notifier.mjs';

const LINK_MS = 10 * 60_000;
const POLL_SECONDS = 25;
const RETRY_MS = 5_000;
const START_RETRY_MS = 60_000;
const ALERT_DEBOUNCE_MS = 1_500;
const MAX_TOKENS = 500;
const FINISHED = new Set(['completed', 'review', 'failed', 'interrupted']);
const ACTIVE = new Set(['starting', 'running']);
const COMMANDS = [
  ['status', 'Office and laptop status'],
  ['pending', 'Show what needs you'],
  ['prompt', 'Send a task: /prompt fix the login bug'],
  ['lock', 'Lock the laptop'],
  ['awake', 'Keep the laptop awake'],
  ['off', 'Lock and sleep the laptop'],
  ['photo', 'Take a camera photo'],
  ['unlink', 'Disconnect this chat'],
  ['help', 'List commands'],
];

export const hashLinkCode = (code) => createHash('sha256').update(String(code)).digest('hex');
const clip = (value, max) => {
  const text = String(value ?? '').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};
const escape = (value) => String(value).replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]);

function sameHash(a, b) {
  const left = Buffer.from(String(a), 'hex');
  const right = Buffer.from(String(b), 'hex');
  return left.length === 32 && left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Telegram companion bot. Runs inside the laptop backend and long-polls Telegram, so it needs no public URL.
 * Only one private chat (the paired owner) can use it.
 * `office` provides: snapshot(), onChange(fn), startPrompt(cabinId, text), decide(id, decision), answer(id, text),
 * lock(), awake(), off(), photo(), status().
 */
export class TelegramBot {
  constructor({ token, office, storePath, chatId = '', fetch = globalThis.fetch, onChange = () => {}, now = Date.now, retryMs = RETRY_MS, startRetryMs = START_RETRY_MS }) {
    if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token || '')) throw new Error('AGENVERSE_TELEGRAM_BOT_TOKEN does not look like a BotFather token.');
    this.api = `https://api.telegram.org/bot${token}`;
    this.office = office;
    this.storePath = storePath;
    this.fetch = fetch;
    this.onChange = onChange;
    this.now = now;
    this.retryMs = retryMs;
    this.startRetryMs = startRetryMs;
    this.fixedChat = String(chatId || '');
    this.chatId = this.fixedChat;
    this.username = '';
    this.link = null;
    this.offset = 0;
    this.closed = false;
    this.tokens = new Map();
    this.nextToken = 1;
    this.alerts = new Map();
    this.known = null;
    this.missions = new Map();
    this.questionMessages = new Map();
    this.alertTimer = null;
  }

  get paired() { return Boolean(this.chatId); }

  // 'unreachable' = token set but Telegram is blocked/offline (retrying); 'rejected' = Telegram refused the token.
  state() { return this.username ? (this.paired ? 'paired' : 'ready') : this.problem || 'off'; }

  // Starts the bot and keeps retrying while Telegram cannot be reached, e.g. on a network that blocks it.
  async launch() {
    while (!this.closed) {
      try {
        await this.start();
        return;
      } catch (error) {
        if (this.closed) return;
        const rejected = /Unauthorized|Not Found/i.test(error.message);
        const problem = rejected ? 'rejected' : 'unreachable';
        if (this.problem !== problem) {
          console.error(rejected
            ? 'Telegram rejected AGENVERSE_TELEGRAM_BOT_TOKEN. Check the token with @BotFather and restart.'
            : `Telegram cannot be reached from this network (${error.cause?.code || error.message}). Retrying in the background.`);
          this.problem = problem;
          this.onChange();
        }
        if (rejected) return;
        await new Promise((resolve) => { this.retryWake = resolve; this.retryTimer = setTimeout(resolve, this.startRetryMs); });
      }
    }
  }

  async call(method, body = {}, { signal, form } = {}) {
    const response = await this.fetch(`${this.api}/${method}`, form
      ? { method: 'POST', body: form, signal }
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
    const data = await response.json().catch(() => ({}));
    if (!data.ok) throw new Error(`Telegram ${method} failed: ${data.description || response.status}`);
    return data.result;
  }

  async loadPairing() {
    if (this.fixedChat || !this.storePath) return;
    try {
      const data = JSON.parse(await readFile(this.storePath, 'utf8'));
      if (/^-?\d{1,20}$/.test(String(data.chatId || ''))) this.chatId = String(data.chatId);
    } catch { /* not paired yet */ }
  }

  async savePairing() {
    if (this.fixedChat || !this.storePath) return;
    await mkdir(dirname(this.storePath), { recursive: true });
    await writeFile(this.storePath, JSON.stringify({ chatId: this.chatId }), { mode: 0o600 });
  }

  // Called when the owner taps "Connect Telegram" in the phone app. Only the hash travels through Firestore.
  allowLink(codeHash) {
    if (!/^[a-f0-9]{64}$/.test(codeHash || '')) throw new Error('Invalid Telegram link request.');
    if (!this.username) throw new Error(this.problem === 'unreachable' ? 'The laptop cannot reach Telegram from this network.' : 'The Telegram bot is not running on the laptop.');
    this.link = { hash: codeHash, expiresAt: this.now() + LINK_MS };
  }

  async unlink() {
    const old = this.chatId;
    if (this.fixedChat) throw new Error('This chat is fixed by AGENVERSE_TELEGRAM_CHAT_ID on the laptop.');
    this.chatId = '';
    this.link = null;
    await this.savePairing();
    this.onChange();
    if (old) await this.send(old, 'Disconnected from AgenVerse. Connect again from the phone app.').catch(() => {});
  }

  async start() {
    await this.loadPairing();
    const me = await this.call('getMe');
    this.username = me.username;
    this.problem = '';
    if (this.closed) return;
    await this.call('setMyCommands', { commands: COMMANDS.map(([command, description]) => ({ command, description })) }).catch(() => {});
    this.unsubscribe?.();
    this.unsubscribe = this.office.onChange?.(() => this.scheduleAlerts());
    await this.checkAlerts(true);
    this.onChange();
    this.loop = this.poll();
    console.log(`Telegram bot @${this.username} is running${this.paired ? ' and paired' : '; connect it from the phone app'}.`);
    await this.notify('🟢 AgenVerse is running on the laptop. Send /status.');
  }

  async stop() {
    this.closed = true;
    clearTimeout(this.alertTimer);
    clearTimeout(this.retryTimer);
    this.retryWake?.();
    this.unsubscribe?.();
    this.abort?.abort();
    await this.loop?.catch(() => {});
  }

  // Best-effort message to the paired chat; never throws or blocks shutdown for long.
  async notify(text) {
    if (!this.paired || !this.username) return;
    const timeout = AbortSignal.timeout(3_000);
    await this.call('sendMessage', { chat_id: this.chatId, text }, { signal: timeout }).catch(() => {});
  }

  async poll() {
    while (!this.closed) {
      this.abort = new AbortController();
      try {
        const updates = await this.call('getUpdates', { offset: this.offset, timeout: POLL_SECONDS, allowed_updates: ['message', 'callback_query'] }, { signal: this.abort.signal });
        for (const update of updates) {
          this.offset = Math.max(this.offset, update.update_id + 1);
          await this.handleUpdate(update).catch((error) => console.error('Telegram update failed:', error.message));
        }
      } catch (error) {
        if (this.closed) return;
        console.error('Telegram polling failed; retrying:', error.message);
        await new Promise((resolve) => setTimeout(resolve, this.retryMs));
      }
    }
  }

  send(chatId, text, extra = {}) {
    return this.call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
  }

  reply(text, extra) { return this.send(this.chatId, text, extra); }

  token(value) {
    const key = (this.nextToken++).toString(36);
    this.tokens.set(key, value);
    if (this.tokens.size > MAX_TOKENS) this.tokens.delete(this.tokens.keys().next().value);
    return key;
  }

  async handleUpdate(update) {
    if (update.callback_query) return this.handleCallback(update.callback_query);
    const message = update.message;
    if (!message?.chat || message.chat.type !== 'private' || typeof message.text !== 'string') return;
    const chatId = String(message.chat.id);
    const [command, ...rest] = message.text.trim().split(/\s+/);
    const name = command.startsWith('/') ? command.slice(1).split('@')[0].toLowerCase() : '';
    if (name === 'start' && rest[0]) return this.pair(chatId, rest[0]);
    if (chatId !== this.chatId) {
      if (name === 'start') await this.send(chatId, 'This is a private AgenVerse bot. Open the AgenVerse phone app → menu → Telegram → Connect.');
      return;
    }
    const args = message.text.trim().slice(command.length).trim();
    const question = message.reply_to_message && this.questionMessages.get(message.reply_to_message.message_id);
    if (question && !name) return this.run(() => this.office.answer(question, message.text.trim()), '✅ Answer sent.');
    switch (name) {
      case 'start': case 'help': return this.reply(this.help());
      case 'status': return this.reply(this.statusText());
      case 'pending': return this.sendPending();
      case 'prompt': return this.prompt(args);
      case 'lock': return this.run(() => this.office.lock(), '🔒 Laptop locked. Agents keep working in the background.');
      case 'awake': return this.run(() => this.office.awake(), '☀️ Keep-awake is on. Send /off when you are done.');
      case 'off': return this.reply('Lock the laptop and put it to sleep?', { reply_markup: { inline_keyboard: [[
        { text: '⏻ Yes, sleep it', callback_data: 'off:y' }, { text: 'Cancel', callback_data: 'off:n' }]] } });
      case 'photo': return this.photo();
      case 'unlink': return this.unlink();
      default:
        if (!name && message.text.trim()) return this.prompt(message.text.trim());
        return this.reply('Unknown command. Send /help.');
    }
  }

  async pair(chatId, code) {
    const link = this.link;
    if (!link || link.expiresAt < this.now() || !/^[A-Za-z0-9_-]{16,64}$/.test(code) || !sameHash(hashLinkCode(code), link.hash)) {
      await this.send(chatId, 'This link has expired or is invalid. Tap "Connect Telegram" in the phone app again.');
      return;
    }
    this.link = null;
    const old = this.chatId;
    this.chatId = chatId;
    await this.savePairing();
    this.onChange();
    if (old && old !== chatId) await this.send(old, 'Another Telegram chat was connected to AgenVerse, so this one was disconnected.').catch(() => {});
    await this.reply(`✅ Connected to AgenVerse.\n\n${this.help()}`);
  }

  help() {
    return ['<b>AgenVerse</b> — alerts and quick actions for your laptop office.', '',
      ...COMMANDS.map(([command, description]) => `/${command} — ${escape(description)}`), '',
      'Tip: any plain message is sent as a task. Reply to a question alert to answer it.'].join('\n');
  }

  async run(action, success) {
    try {
      await action();
      await this.reply(success);
    } catch (error) {
      await this.reply(`⚠️ ${escape(clip(error.message || 'Failed.', 300))}`);
    }
  }

  statusText() {
    const snapshot = this.office.snapshot();
    const extra = this.office.status?.() || {};
    const cabins = snapshot.cabins || [];
    const working = cabins.filter((cabin) => ACTIVE.has(cabin.status)).length;
    const waiting = (snapshot.approvals?.length || 0) + (snapshot.questions?.length || 0);
    const lines = [`<b>AgenVerse</b> · ${working} working · ${waiting ? `🔔 ${waiting} need you` : '✓ all clear'}`,
      `💻 Phone relay: ${extra.relay ? 'connected' : 'not connected'} · Power: ${escape(extra.power || 'normal')}`, ''];
    for (const cabin of cabins) {
      lines.push(`• <b>${escape(cabin.name)}</b> — ${escape(cabin.status)}${cabin.request ? `: ${escape(clip(cabin.request, 80))}` : ''}`);
    }
    if (!cabins.length) lines.push('No cabins yet.');
    return lines.join('\n');
  }

  cabinName(cabinId) {
    return this.office.snapshot().cabins?.find((cabin) => cabin.id === cabinId)?.name || 'Cabin';
  }

  async prompt(text) {
    if (!text) return this.reply('Send the task after the command, e.g. <code>/prompt run the tests</code>.');
    if (text.length > 4000) return this.reply('The task is too long (4,000 characters max).');
    const cabins = this.office.snapshot().cabins || [];
    if (!cabins.length) return this.reply('There are no cabins on the laptop yet.');
    if (cabins.length === 1) return this.startPrompt(cabins[0].id, text);
    const key = this.token({ type: 'prompt', text });
    const rows = cabins.slice(0, 10).map((cabin) => [{ text: `${cabin.name} · ${cabin.status}`, callback_data: `p:${key}:${cabin.id}`.slice(0, 64) }]);
    return this.reply(`Which cabin should do this?\n<i>${escape(clip(text, 200))}</i>`, { reply_markup: { inline_keyboard: rows } });
  }

  startPrompt(cabinId, text) {
    return this.run(() => this.office.startPrompt(cabinId, text), `🚀 Sent to <b>${escape(this.cabinName(cabinId))}</b>. I will tell you when it finishes.`);
  }

  async photo() {
    try {
      const image = await this.office.photo();
      const match = /^data:image\/jpeg;base64,(.+)$/.exec(image || '');
      if (!match) throw new Error('The laptop sent no photo.');
      const form = new FormData();
      form.append('chat_id', this.chatId);
      form.append('caption', `📷 Laptop camera · ${new Date(this.now()).toLocaleTimeString()}`);
      form.append('photo', new Blob([Buffer.from(match[1], 'base64')], { type: 'image/jpeg' }), 'camera.jpg');
      await this.call('sendPhoto', {}, { form });
    } catch (error) {
      await this.reply(`⚠️ ${escape(clip(error.message || 'Photo failed.', 300))}`);
    }
  }

  async handleCallback(query) {
    const chatId = String(query.message?.chat?.id || '');
    const answer = (text) => this.call('answerCallbackQuery', { callback_query_id: query.id, ...(text ? { text } : {}) }).catch(() => {});
    if (!this.chatId || chatId !== this.chatId) return answer('Not allowed.');
    const [kind, key, extra] = String(query.data || '').split(':');
    const done = (text) => this.call('editMessageReplyMarkup', { chat_id: chatId, message_id: query.message.message_id, reply_markup: { inline_keyboard: [] } })
      .catch(() => {}).then(() => answer(text));
    if (kind === 'off') {
      await done(key === 'y' ? 'Sleeping…' : 'Cancelled');
      if (key === 'y') await this.run(() => this.office.off(), '⏻ The laptop is locking and going to sleep. It will show as offline.');
      return;
    }
    const target = this.tokens.get(key);
    if (!target) return answer('This button has expired.');
    if (kind === 'p' && target.type === 'prompt') {
      this.tokens.delete(key);
      await done('Sending…');
      return this.startPrompt(extra, target.text);
    }
    if ((kind === 'a' || kind === 'r') && target.type === 'approval') {
      await done(kind === 'a' ? 'Approved' : 'Rejected');
      return this.run(() => this.office.decide(target.id, kind === 'a' ? 'approve' : 'reject'), kind === 'a' ? '✅ Approved.' : '⛔ Rejected.');
    }
    if (kind === 'q' && target.type === 'question') {
      const choice = target.choices?.[Number(extra)];
      if (choice === undefined) return answer('Unknown choice.');
      await done('Answer sent');
      return this.run(() => this.office.answer(target.id, choice), `✅ Answered: ${escape(choice)}`);
    }
    return answer('Unknown action.');
  }

  pendingItems(snapshot = this.office.snapshot()) {
    return [
      ...(snapshot.approvals || []).map((item) => ({ ...item, type: 'approval' })),
      ...(snapshot.questions || []).map((item) => ({ ...item, type: 'question' })),
    ];
  }

  async sendPending() {
    const items = this.pendingItems();
    if (!items.length) return this.reply('✓ Nothing needs you right now.');
    for (const item of items.slice(0, 10)) await this.sendAlert(item);
  }

  async sendAlert(item) {
    const where = `${escape(this.cabinName(item.cabinId))} · ${escape(item.role || 'Agent')}`;
    if (item.type === 'approval') {
      const key = this.token({ type: 'approval', id: item.id });
      const text = `🔔 <b>Approval needed</b> (${where})${item.risk ? ` · risk: ${escape(item.risk)}` : ''}\n${escape(clip(item.title, 200))}${item.detail ? `\n<code>${escape(clip(item.detail, 500))}</code>` : ''}`;
      const sent = await this.reply(text, { reply_markup: { inline_keyboard: [[
        { text: '✅ Approve', callback_data: `a:${key}` }, { text: '⛔ Reject', callback_data: `r:${key}` }]] } });
      this.alerts.set(item.id, sent.message_id);
      return;
    }
    const choices = (item.choices || []).slice(0, 8);
    const key = this.token({ type: 'question', id: item.id, choices });
    const sent = await this.reply(`❓ <b>Question</b> (${where})\n${escape(clip(item.question, 600))}\n\n<i>Tap a choice or reply to this message.</i>`,
      choices.length ? { reply_markup: { inline_keyboard: choices.map((choice, index) => [{ text: clip(choice, 60), callback_data: `q:${key}:${index}` }]) } } : {});
    this.alerts.set(item.id, sent.message_id);
    this.questionMessages.set(sent.message_id, item.id);
  }

  scheduleAlerts() {
    if (this.closed || this.alertTimer) return;
    this.alertTimer = setTimeout(() => {
      this.alertTimer = null;
      void this.checkAlerts(false).catch((error) => console.error('Telegram alert failed:', error.message));
    }, ALERT_DEBOUNCE_MS);
  }

  // Sends only changes: new approvals/questions and finished tasks. Existing items at startup are not re-sent.
  async checkAlerts(initial) {
    const snapshot = this.office.snapshot();
    const items = this.pendingItems(snapshot);
    const ids = new Set(items.map((item) => item.id));
    const fresh = initial || !this.known ? [] : items.filter((item) => !this.known.has(item.id));
    const resolved = this.known ? [...this.known].filter((id) => !ids.has(id)) : [];
    this.known = ids;
    const finished = [];
    for (const cabin of snapshot.cabins || []) {
      const before = this.missions.get(cabin.id);
      this.missions.set(cabin.id, { missionId: cabin.missionId, status: cabin.status });
      if (!initial && before && cabin.missionId && FINISHED.has(cabin.status)
        && (before.missionId !== cabin.missionId || !FINISHED.has(before.status))) finished.push(cabin);
    }
    if (initial || !this.paired) return;
    for (const id of resolved) {
      const messageId = this.alerts.get(id);
      this.alerts.delete(id);
      if (messageId) await this.call('editMessageReplyMarkup', { chat_id: this.chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }).catch(() => {});
    }
    for (const item of fresh) await this.sendAlert(item);
    for (const cabin of finished) {
      const icon = cabin.status === 'failed' || cabin.status === 'interrupted' ? '❌' : '✅';
      const outcome = { completed: 'finished', review: 'finished — changes ready to review on the laptop', failed: 'failed', interrupted: 'was interrupted' }[cabin.status];
      // Lead with the report's one-line outcome, then the rest of the report.
      const headline = cabin.status === 'failed' ? '' : outcomeLine(cabin.summary);
      const detail = cabin.status === 'failed' ? cabin.error : cabin.summary;
      await this.reply(`${icon} <b>${escape(cabin.name)}</b> ${outcome}.${cabin.request ? `\nTask: <i>${escape(clip(cabin.request, 150))}</i>` : ''}${headline ? `\n<b>${escape(headline)}</b>` : ''}${detail ? `\n${escape(clip(detail, 600))}` : ''}`);
    }
  }
}
