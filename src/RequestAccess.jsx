import { useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, configured, db, officeId } from './remote-firebase.js';
import './remote-office.css';

export function RequestAccess() {
  const [user, setUser] = useState(undefined);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!auth) return undefined;
    return onAuthStateChanged(auth, setUser, (failure) => setError(failure.message));
  }, []);

  async function login(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try { await signInWithEmailAndPassword(auth, email, password); setPassword(''); }
    catch (failure) { setError(`Sign-in failed: ${failure.message}`); }
    finally { setBusy(false); }
  }

  async function request() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await setDoc(doc(db, 'agenverseRemote', officeId, 'accessRequests', user.uid),
        { uid: user.uid, status: 'pending', requestedAt: serverTimestamp() });
      setMessage('Request sent. The owner can see it when their phone page is open.');
    } catch (failure) {
      setError(`Request was not accepted. Check authorization or wait before retrying: ${failure.message}`);
    } finally { setBusy(false); }
  }

  if (!configured) return <main className="remote-panel"><h1>Access requests are not configured</h1></main>;
  if (user === undefined) return <main className="remote-panel">Checking sign-in…{error && <p role="alert">{error}</p>}</main>;
  return <main className="remote-panel remote-login"><h1>Request laptop access</h1>
    <p>Requests notify the owner when their phone page is open. They do not unlock Windows.</p>
    {user ? <>
      <button className="btn btn-primary" type="button" disabled={busy} onClick={request}>Send access request</button>
      <button className="btn btn-small" type="button" onClick={() => signOut(auth).catch((failure) => setError(failure.message))}>Sign out</button>
    </> : <form onSubmit={login}>
      <div className="field"><label htmlFor="request-email">Email</label><input id="request-email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required /></div>
      <div className="field"><label htmlFor="request-password">Password</label><input id="request-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></div>
      <button className="btn btn-primary" disabled={busy}>Sign in</button>
    </form>}
    {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
  </main>;
}
