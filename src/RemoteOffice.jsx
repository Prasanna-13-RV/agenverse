import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { collection, doc, onSnapshot, query, runTransaction, serverTimestamp, Timestamp, where } from 'firebase/firestore';
import { RemoteKeepAwake } from './RemoteKeepAwake.jsx';
import { AuthShell } from './AuthShell.jsx';
import { auth, configured, db, officeId } from './remote-firebase.js';
import './remote-office.css';

const emptyState = { cabins: [] };
const messages = {
  queued: 'Prompt submitted; waiting for the laptop.',
  claimed: 'Laptop received the prompt. Starting the task…',
  started: 'Task started on the laptop.',
  rejected: 'The task could not start or expired. Check the laptop before trying again.',
};

export function OfficeScene({ state }) {
  const node = useRef(null);
  const scene = useRef(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let instance;
    import('./main.js').then(({ mountOffice }) => mountOffice(node.current, () => {}, () => {}))
      .then((result) => {
        instance = result;
        if (!active) { result.dispose(); return; }
        scene.current = result;
        setReady(true);
      }).catch((failure) => { if (active) setError(failure.message); });
    return () => { active = false; scene.current = null; instance?.dispose(); };
  }, []);
  useEffect(() => { if (ready) scene.current?.update(state, []); }, [state, ready]);
  return <div className="remote-scene-wrap"><div className="remote-scene" ref={node} role="img" aria-label="3D office" />
    {error && <p role="alert">The 3D office could not start: {error}</p>}</div>;
}

function SignedInOffice({ user }) {
  const [state, setState] = useState(emptyState);
  const [fresh, setFresh] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [cabinId, setCabinId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const receipt = useRef(null);
  const receiptTimer = useRef(null);
  const [accessRequests, setAccessRequests] = useState([]);
  const [accessError, setAccessError] = useState('');

  useEffect(() => {
    const ref = doc(db, 'agenverseRemote', officeId, 'state', 'current');
    const unsubscribe = onSnapshot(ref, { includeMetadataChanges: true }, (result) => {
      setState(result.data() || emptyState);
      setFresh(result.exists() && !result.metadata.fromCache);
      setError('');
    }, (failure) => { setFresh(false); setError(`Unable to receive office state: ${failure.message}`); });
    const timer = setInterval(() => setNow(Date.now()), 2000);
    return () => { unsubscribe(); clearInterval(timer); receipt.current?.(); clearTimeout(receiptTimer.current); };
  }, []);

  useEffect(() => {
    const requests = query(collection(db, 'agenverseRemote', officeId, 'accessRequests'), where('status', '==', 'pending'));
    return onSnapshot(requests, (result) => {
      setAccessRequests(result.docs.map((entry) => ({ id: entry.id, ...entry.data() })));
      setAccessError('');
    }, (failure) => setAccessError(`Unable to receive access requests: ${failure.message}`));
  }, []);

  const updatedAt = state.updatedAt?.toMillis?.() || 0;
  const online = fresh && navigator.onLine && updatedAt > 0 && now - updatedAt < 45_000;
  const cabins = state.cabins || [];
  useEffect(() => {
    if (!cabins.some((cabin) => cabin.id === cabinId)) setCabinId(cabins[0]?.id || '');
  }, [cabins, cabinId]);

  async function submit(event) {
    event.preventDefault();
    if (pending.current || !online || !cabinId || !prompt.trim()) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    const stateRef = doc(db, 'agenverseRemote', officeId, 'state', 'current');
    const requestRef = doc(collection(db, 'agenverseRemote', officeId, 'prompts'));
    const expiresAt = Timestamp.fromMillis(Date.now() + 20_000);
    let submitted = false;
    try {
      await runTransaction(db, async (tx) => {
        const current = await tx.get(stateRef);
        const data = current.data();
        if (!data?.instanceId || !data.updatedAt || Date.now() - data.updatedAt.toMillis() >= 45_000) {
          throw new Error('The laptop is offline. Prompt was not submitted.');
        }
        tx.set(requestRef, { uid: user.uid, email: user.email, cabinId, prompt: prompt.trim(), instanceId: data.instanceId,
          status: 'queued', createdAt: serverTimestamp(), expiresAt });
      });
      submitted = true;
      setPrompt('');
      setMessage(messages.queued);
      receipt.current?.();
      clearTimeout(receiptTimer.current);
      receiptTimer.current = setTimeout(() => {
        setMessage('The outcome is unconfirmed. Check the laptop before sending the prompt again.');
        setBusy(false);
      }, 30_000);
      receipt.current = onSnapshot(requestRef, (result) => {
        const status = result.data()?.status;
        if (messages[status]) setMessage(messages[status]);
        if (status === 'started' || status === 'rejected') {
          clearTimeout(receiptTimer.current);
          setBusy(false);
        }
      }, (failure) => {
        clearTimeout(receiptTimer.current);
        setBusy(false);
        setError(`Unable to follow prompt status. Check the laptop before retrying: ${failure.message}`);
      });
    } catch (failure) {
      setError(`Prompt not confirmed. Check the laptop before retrying: ${failure.message}`);
    } finally {
      pending.current = false;
      if (!submitted) setBusy(false);
    }
  }

  return <main className="remote-page">
    <header className="remote-header"><div><strong>AgenVerse</strong><p>{online ? 'Laptop online' : 'Laptop offline or connection unverified'}</p></div>
      <button className="btn btn-small" onClick={() => signOut(auth).catch((failure) => setError(failure.message))}>Sign out</button></header>
    <OfficeScene state={state} />
    <section className="remote-panel">
      <h2>Laptop access requests</h2>
      <p>These requests do not unlock Windows. Only someone with Windows credentials can unlock the laptop.</p>
      {accessRequests.length === 0 && <p>No pending requests.</p>}
      {accessRequests.map((request) => <div key={request.id}>
        <p>Access requested by account {request.uid}.</p>
        <button className="btn btn-small" type="button" onClick={() => {
          const ref = doc(db, 'agenverseRemote', officeId, 'accessRequests', request.id);
          runTransaction(db, async (tx) => {
            const current = (await tx.get(ref)).data();
            if (current?.status !== 'pending' || !current.requestedAt?.isEqual(request.requestedAt)) {
              throw new Error('The request changed. Review the latest request.');
            }
            tx.update(ref, { status: 'acknowledged' });
          })
            .catch((failure) => setAccessError(`Unable to acknowledge request: ${failure.message}`));
        }}>Acknowledge</button>
      </div>)}
      {accessError && <p role="alert">{accessError}</p>}
      <RemoteKeepAwake db={db} officeId={officeId} instanceId={state.instanceId} online={online} status={state.keepAwake} />
      <h2>Send a prompt</h2>
      <p>Questions, approvals and applying changes remain on the laptop.</p>
      <form onSubmit={submit}>
        <div className="field"><label htmlFor="remote-cabin">Cabin</label><select id="remote-cabin" value={cabinId} onChange={(event) => setCabinId(event.target.value)} required>
          {cabins.map((cabin) => <option value={cabin.id} key={cabin.id}>{cabin.name} — {cabin.status}</option>)}
        </select></div>
        <div className="field"><label htmlFor="remote-prompt">Prompt</label><textarea id="remote-prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)} maxLength={4000} required /></div>
        <button className="btn btn-primary" disabled={!online || busy || !cabinId || !prompt.trim()}>Send to laptop</button>
      </form>
      {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
      <h2>Agent status</h2>
      {cabins.map((cabin) => <div key={cabin.id}><strong>{cabin.name}: {cabin.status}</strong>
        <ul>{cabin.agents.map((agent) => <li key={agent.id}>{agent.role}: {agent.state}</li>)}</ul>
        {(cabin.questions > 0 || cabin.approvals > 0 || cabin.changes > 0) && <p>Attention needed on the laptop.</p>}</div>)}
    </section>
  </main>;
}

export function RemoteOffice() {
  const [user, setUser] = useState(undefined);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!auth) return undefined;
    return onAuthStateChanged(auth, setUser, (failure) => setError(failure.message));
  }, []);
  async function login(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try { await signInWithEmailAndPassword(auth, email, password); setPassword(''); }
    catch (failure) { setError(`Sign-in failed: ${failure.message}`); }
    finally { setBusy(false); }
  }
  if (!configured) return <main className="remote-panel"><h1>Remote office is not configured</h1><p>Set the Firebase and office build variables before publishing.</p></main>;
  if (user === undefined) return <main className="remote-panel">Checking sign-in…{error && <p role="alert">{error}</p>}</main>;
  if (user) return <SignedInOffice user={user} />;
  return <AuthShell eyebrow="YOUR OFFICE, ANYWHERE" title="Welcome back.">
    <form onSubmit={login}>
      <p className="auth-description">Sign in to connect with your office from your phone.</p>
      <div className="field"><label htmlFor="remote-email">Worldline email</label><input id="remote-email" type="email" autoComplete="username" placeholder="you@worldline.com" value={email} onChange={(event) => setEmail(event.target.value)} required /></div>
      <div className="field"><label htmlFor="remote-password">Password</label><input id="remote-password" type="password" autoComplete="current-password" placeholder="Enter your password" value={password} onChange={(event) => setPassword(event.target.value)} required /></div>
      <button className="btn btn-primary" disabled={busy}>{busy ? 'Signing in…' : 'Enter the office'} <span aria-hidden="true">→</span></button>
      <p className="auth-footnote">New here? Create your account on the laptop, then sign in to request access.</p>
      {error && <p id="login-message" role="alert">{error}</p>}
    </form>
  </AuthShell>;
}
