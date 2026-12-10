import { useEffect, useRef, useState } from 'react';
import { doc, runTransaction, serverTimestamp } from 'firebase/firestore';

const HEARTBEAT_MS = 30_000;
const MAX_SESSION_MS = 8 * 60 * 60_000;

export function RemoteKeepAwake({ db, officeId, instanceId, online, status }) {
  const [session, setSession] = useState(null);
  const [grace, setGrace] = useState(2);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const current = useRef(null);
  const lastHeartbeat = useRef(0);
  const appliedGrace = useRef(2);
  const graceRef = useRef(grace);
  graceRef.current = grace;

  async function updateSession(id, enabled) {
    const ref = doc(db, 'agenverseRemote', officeId, 'control', 'session');
    await runTransaction(db, async (tx) => {
      const snapshot = await tx.get(ref);
      if (snapshot.data()?.sessionId !== id) throw new Error('The remote session was replaced or ended.');
      if (enabled && snapshot.data()?.enabled !== true) throw new Error('The remote session has ended.');
      tx.update(ref, { enabled, heartbeatAt: serverTimestamp(), graceMinutes: graceRef.current });
    });
  }

  useEffect(() => {
    if (!session) return undefined;
    const timer = setInterval(() => {
      if (current.current !== session.id) return;
      if (Date.now() - lastHeartbeat.current >= appliedGrace.current * 60_000) {
        current.current = null;
        setSession(null);
        setError('Phone contact was lost beyond the grace period. Start another session if needed.');
        return;
      }
      if (Date.now() - session.started >= MAX_SESSION_MS) {
        current.current = null;
        setSession(null);
        setError('The eight-hour session limit was reached. Start another session if needed.');
        return;
      }
      updateSession(session.id, true)
        .then(() => {
          lastHeartbeat.current = Date.now();
          appliedGrace.current = graceRef.current;
          setError('');
        })
        .catch((failure) => setError(`Keep-awake heartbeat failed: ${failure.message}`));
    }, HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [session]);

  async function start() {
    if (!online || busy || !instanceId) return;
    setBusy(true);
    setError('');
    const id = crypto.randomUUID();
    try {
      const ref = doc(db, 'agenverseRemote', officeId, 'control', 'session');
      await runTransaction(db, async (tx) => {
        await tx.get(ref);
        tx.set(ref, { enabled: true, instanceId, sessionId: id, graceMinutes: graceRef.current,
          startedAt: serverTimestamp(), heartbeatAt: serverTimestamp() });
      });
      current.current = id;
      lastHeartbeat.current = Date.now();
      appliedGrace.current = graceRef.current;
      setSession({ id, started: Date.now() });
    } catch (failure) {
      setError(`Unable to start keep-awake: ${failure.message}`);
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    if (!session || busy) return;
    setBusy(true);
    current.current = null;
    try {
      await updateSession(session.id, false);
      setSession(null);
      setError('');
    } catch (failure) {
      setSession(null);
      setError(`Stop was not confirmed; the laptop will release keep-awake after the grace period: ${failure.message}`);
    } finally {
      setBusy(false);
    }
  }

  return <section>
    <h2>Keep laptop awake</h2>
    <p>Lock Windows separately before leaving. Company policy, sleep or shutdown may override this keep-awake request.</p>
    <div className="field"><label htmlFor="remote-grace">Disconnect grace period (minutes)</label>
      <select id="remote-grace" value={grace} onChange={(event) => setGrace(Number(event.target.value))}>
        {[1, 2, 3, 5, 10].map((minutes) => <option key={minutes} value={minutes}>{minutes}</option>)}
      </select>
    </div>
    {session
      ? <button className="btn" type="button" disabled={busy} onClick={stop}>End keep-awake session</button>
      : <button className="btn" type="button" disabled={busy || !online || status?.status === 'disabled'} onClick={start}>Start keep-awake session</button>}
    <p role="status">Laptop keep-awake: {status?.status || 'unknown'}{status?.error ? ` — ${status.error}` : ''}.
      {session ? ' Session ends after eight hours or after phone contact is lost.' : ''}</p>
    {status?.status === 'disabled' && <p>Enable the laptop relay’s keep-awake setting first.</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
