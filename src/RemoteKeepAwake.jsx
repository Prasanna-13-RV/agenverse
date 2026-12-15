import { useEffect, useRef, useState } from 'react';
import { doc, onSnapshot, runTransaction, serverTimestamp } from 'firebase/firestore';

const MAX_SESSION_MS = 8 * 60 * 60_000;
const CONFIRM_MS = 5_000;

export function RemoteKeepAwake({ db, officeId, instanceId, online, status }) {
  const [control, setControl] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const confirmTimer = useRef(null);
  const ref = doc(db, 'agenverseRemote', officeId, 'control', 'session');

  useEffect(() => {
    const unsubscribe = onSnapshot(ref, (snapshot) => setControl(snapshot.data() || null),
      (failure) => setError(`Unable to read the keep-awake session: ${failure.message}`));
    return () => { unsubscribe(); clearTimeout(confirmTimer.current); };
  }, [officeId]);

  const started = control?.startedAt?.toMillis?.();
  const active = control?.enabled === true && control.instanceId === instanceId
    && Number.isFinite(started) && Date.now() - started < MAX_SESSION_MS;

  async function start() {
    if (!online || busy || !instanceId) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await runTransaction(db, async (tx) => {
        await tx.get(ref);
        tx.set(ref, { enabled: true, sleep: false, instanceId, sessionId: crypto.randomUUID(),
          startedAt: serverTimestamp(), updatedAt: serverTimestamp() });
      });
    } catch (failure) {
      setError(`Unable to start keep-awake: ${failure.message}`);
    } finally {
      setBusy(false);
    }
  }

  async function off() {
    if (!active || busy) return;
    if (!confirming) {
      setConfirming(true);
      clearTimeout(confirmTimer.current);
      confirmTimer.current = setTimeout(() => setConfirming(false), CONFIRM_MS);
      return;
    }
    clearTimeout(confirmTimer.current);
    setConfirming(false); setBusy(true); setError('');
    try {
      await runTransaction(db, async (tx) => {
        const current = (await tx.get(ref)).data();
        if (current?.enabled !== true || current.sessionId !== control.sessionId) throw new Error('The session already ended.');
        tx.update(ref, { enabled: false, sleep: true, updatedAt: serverTimestamp() });
      });
      setNotice('Off sent. The laptop will lock and then sleep (or hibernate) in a few seconds, and then show as offline.');
    } catch (failure) {
      setError(`Off was not sent: ${failure.message}`);
    } finally {
      setBusy(false);
    }
  }

  const laptop = status?.status || 'unknown';
  const label = active && !['active', 'starting', 'error'].includes(laptop) ? 'Waiting for the laptop to confirm'
    : { active: 'Staying awake', starting: 'Starting…', sleeping: 'Going to sleep', inactive: 'Normal power settings', error: 'Error', disabled: 'Disabled on the laptop' }[laptop] || 'Normal power settings';
  return <section>
    <h2>Keep laptop awake <span className="state-chip" data-state={active ? 'on' : 'off'}>{active ? 'On' : 'Off'}</span></h2>
    <p className="hint">Keeps the laptop and display on while the session is active. This uses more power; lock the laptop before leaving it unattended.</p>
    {active
      ? <button className="btn btn-danger btn-block" type="button" disabled={busy} onClick={off}>{confirming ? 'Tap again to lock and sleep the laptop' : '⏻ Off — lock and sleep laptop'}</button>
      : <button className="btn btn-primary btn-block" type="button" disabled={busy || !online || laptop === 'disabled'} onClick={start}>☀️ Keep laptop awake</button>}
    <p role="status" className="hint">Status: {label}{status?.error ? ` — ${status.error}` : ''}.
      {active && started ? ` Since ${new Date(started).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}; stops automatically after eight hours.` : ''}</p>
    {laptop === 'disabled' && <p>Enable the laptop relay’s keep-awake setting first.</p>}
    {notice && <p role="status" className="banner" data-tone="ok">{notice}</p>}
    {error && <p role="alert" className="banner" data-tone="error">{error}</p>}
    <details className="how"><summary>How it works</summary><p>Off locks Windows and then puts the laptop to sleep. Laptops without classic sleep (Modern Standby) hibernate instead. To keep it running but unusable while you are away, use Lock laptop.</p></details>
  </section>;
}
