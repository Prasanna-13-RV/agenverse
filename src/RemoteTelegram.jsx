import { useState } from 'react';
import { sendCommand } from './remote-commands.js';

const perks = [
  ['🔔', 'Instant alerts', 'Approvals, questions and finished tasks arrive as Telegram notifications.'],
  ['✅', 'One-tap answers', 'Approve, reject or answer an agent right from the notification.'],
  ['⚡', 'Quick commands', '/status, /prompt, /lock, /awake, /off and /photo, even on a slow connection.'],
  ['🪶', 'Light on data', 'Telegram does not use your Firebase quota. Use this app for the 3D office.'],
];

async function linkCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const code = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
  const hash = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
  return { code, hash };
}

export function RemoteTelegram({ db, officeId, user, online, features }) {
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const state = features.telegram || 'off';
  const bot = features.telegramBot || '';
  const problem = state === 'unreachable' || state === 'rejected';

  async function connect() {
    setBusy(true); setError(''); setNotice(''); setLink('');
    try {
      const { code, hash } = await linkCode();
      // Only the hash goes through Firestore; the code itself goes straight to Telegram.
      await sendCommand({ db, officeId, user, action: 'telegram-link', targetId: hash });
      setLink(`https://t.me/${bot}?start=${code}`);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true); setError(''); setNotice(''); setLink('');
    try {
      await sendCommand({ db, officeId, user, action: 'telegram-unlink', targetId: 'telegram' });
      setNotice('Telegram disconnected.');
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <section className="card telegram-hero">
      <span className="telegram-logo" aria-hidden="true">✈️</span>
      <div><h2>Telegram <span className="state-chip" data-state={state === 'paired' ? 'on' : 'off'}>{{ paired: 'Connected', ready: 'Not connected', unreachable: 'Blocked', rejected: 'Bad token' }[state] || 'Not set up'}</span></h2>
        <p className="hint">{bot ? `@${bot}` : 'Companion bot for alerts and quick actions'}</p></div>
    </section>
    {state === 'off' && <section className="card"><h2>Set up the bot</h2>
      <ol className="steps">
        <li>In Telegram, open <b>@BotFather</b>, send <code>/newbot</code> and copy the token.</li>
        <li>On the laptop, add <code>AGENVERSE_TELEGRAM_BOT_TOKEN=…</code> to <code>.env</code>.</li>
        <li>Restart <code>npm start</code>, then come back here and tap Connect.</li>
      </ol>
      <p className="hint">The token stays on the laptop. Nothing extra to host: the laptop asks Telegram for new messages itself.</p></section>}
    {state === 'unreachable' && <section className="card banner" data-tone="error" role="status"><h2>Laptop can’t reach Telegram</h2>
      <p>The bot token is set, but this network blocks Telegram (common on company networks). The laptop keeps retrying every minute and connects by itself on a network that allows it.</p>
      <p className="hint">Everything else in this app still works. Do not bypass your company network rules to use Telegram.</p></section>}
    {state === 'rejected' && <section className="card banner" data-tone="error" role="status"><h2>Telegram rejected the token</h2>
      <p>Copy the token again from <b>@BotFather</b> (<code>/mybots</code> → API Token), update <code>AGENVERSE_TELEGRAM_BOT_TOKEN</code> in <code>.env</code> and restart <code>npm start</code>.</p></section>}
    {state !== 'off' && !problem && <section className="card">
      {state === 'paired'
        ? <><p>Your Telegram chat is connected. Alerts will arrive there.</p>
          <div className="button-row">
            <a className="btn btn-primary" href={`https://t.me/${bot}`} target="_blank" rel="noreferrer">Open chat</a>
            <button className="btn" type="button" disabled={busy || !online} onClick={connect}>Move to another chat</button>
            <button className="btn btn-danger" type="button" disabled={busy || !online} onClick={disconnect}>Disconnect</button></div></>
        : <><p>Connect your Telegram so the laptop can message you.</p>
          <button className="btn btn-primary btn-block" type="button" disabled={busy || !online} onClick={connect}>{busy ? 'Preparing…' : '✈️ Connect Telegram'}</button></>}
      {link && <div className="banner" data-tone="ok" role="status"><p>Link ready for 10 minutes. Open it and press <b>Start</b>.</p>
        <a className="btn btn-primary btn-block" href={link} target="_blank" rel="noreferrer">Open Telegram</a></div>}
      {!online && <p className="hint">The laptop is offline.</p>}
      {notice && <p role="status" className="banner" data-tone="ok">{notice}</p>}
      {error && <p role="alert" className="banner" data-tone="error">{error}</p>}
      <p className="hint">Only the office owner can connect, and only one private chat at a time.</p>
    </section>}
    <section className="card"><h2>What you get</h2>
      <ul className="perk-list">{perks.map(([icon, title, text]) => <li key={title}><span aria-hidden="true">{icon}</span><div><b>{title}</b><p className="hint">{text}</p></div></li>)}</ul>
      <details className="how"><summary>Commands</summary><p><code>/status</code> office and power · <code>/pending</code> what needs you · <code>/prompt text</code> new task (or just type) · <code>/lock</code> · <code>/awake</code> · <code>/off</code> lock and sleep · <code>/photo</code> camera snapshot · <code>/unlink</code>.</p></details>
      <details className="how"><summary>Privacy</summary><p>Alert text (task names, approval titles, short answers) passes through Telegram’s servers. Check your company policy before connecting a work laptop. Full logs and code never leave the laptop.</p></details>
    </section>
  </>;
}
