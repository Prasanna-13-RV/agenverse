import { useEffect, useRef, useState } from 'react';
import { sendCommand } from './remote-commands.js';
import { clientLabel } from './office-sessions.js';

const stateLabel = { waiting: 'Waiting for you', working: 'Working', idle: 'Idle', closed: 'Closed' };

export function RemoteLock({ db, officeId, user, online, available }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function lock() {
    if (!confirming) {
      setConfirming(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setConfirming(false), 5000);
      return;
    }
    clearTimeout(timer.current);
    setConfirming(false); setBusy(true); setError(''); setNotice('');
    try {
      await sendCommand({ db, officeId, user, action: 'lock' });
      setNotice('Laptop locked. Agents and prompts from this phone keep running.');
    } catch (failure) { setError(`Not locked: ${failure.message}`); }
    finally { setBusy(false); }
  }
  return <section>
    <h2>Lock laptop</h2>
    <p className="hint">Nobody can use the laptop, but your agents keep working.</p>
    <button className="btn btn-danger btn-block" type="button" disabled={!online || busy || !available} onClick={lock}>
      {busy ? 'Locking…' : confirming ? 'Tap again to lock the laptop' : '🔒 Lock laptop now'}</button>
    {!available && <p className="hint">Locking is turned off on the laptop (AGENVERSE_REMOTE_LOCK=0).</p>}
    {notice && <p role="status" className="banner" data-tone="ok">{notice}</p>}
    {error && <p role="alert" className="banner" data-tone="error">{error}</p>}
    <details className="how"><summary>How it works</summary><p>This is the normal Windows lock screen. Unlocking needs your Windows password or PIN at the laptop; it can never be unlocked from the phone.</p></details>
  </section>;
}

// Copilot sessions running in Android Studio, VS Code or the Copilot CLI on the laptop.
export function RemoteSessions({ sessions }) {
  const waiting = sessions.filter((session) => session.state === 'waiting').length;
  return <section>
    <h2>Android Studio, VS Code &amp; CLI sessions {waiting > 0 && <b className="pill pill-alert">{waiting} waiting</b>}</h2>
    {sessions.length === 0 && <p className="hint">No other Copilot sessions are running on the laptop.</p>}
    <ul className="session-list">{sessions.map((session) => <li key={session.id} data-state={session.state}>
      <strong>{session.folder || session.title}</strong><span>{clientLabel(session.client)}{session.folder ? ` · ${session.title}` : ''}</span><em>{stateLabel[session.state] || session.state}</em>
    </li>)}</ul>
    <details className="how"><summary>What can I do with these from here?</summary><p>When a session is idle, send it a prompt from the Prompt tab or the Office tab. The laptop continues that conversation with its full history on a reviewed copy of the project folder, and you can approve its requests here. The app itself does not show that follow-up, and its own questions and approvals still have to be answered on the laptop.</p></details>
  </section>;
}
