import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { OfficeScene } from './RemoteOffice.jsx';
import { configured, db, officeId } from './remote-firebase.js';
import './remote-office.css';

export function GuestOffice() {
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());
  const match = location.hash.match(/^#view=([A-Za-z0-9_-]{1,64})\.([A-Za-z0-9_-]{43})$/);
  useEffect(() => {
    if (!configured || !match || match[1] !== officeId) return undefined;
    const unsubscribe = onSnapshot(doc(db, 'agenverseRemote', officeId, 'views', match[2]), { includeMetadataChanges: true }, (snapshot) => {
      if (!snapshot.exists() || snapshot.metadata.fromCache) {
        setState(null);
        setError('This link is expired, revoked or cannot be verified.');
        return;
      }
      setState(snapshot.data());
      setError('');
    }, () => { setState(null); setError('This link is expired, revoked or cannot be verified.'); });
    const timer = setInterval(() => setNow(Date.now()), 2000);
    return () => { unsubscribe(); clearInterval(timer); };
  }, []);
  const live = state?.expiresAt?.toMillis() > now;
  const online = live && state?.updatedAt?.toMillis() > now - 45_000;
  return <main className="remote-page">
    <header className="remote-header"><div><strong>AgenVerse — read-only</strong><p>{online ? 'Laptop online' : 'Laptop offline or link expired'}</p></div>
      <a className="btn btn-small" href={location.pathname}>Sign in</a></header>
    {live && <OfficeScene state={state} />}
    <section className="remote-panel"><p>This view is read-only. Sign in with an approved account to use remote controls.</p>
      {(!configured || !match || match[1] !== officeId) && <p role="alert">This link is invalid or the remote office is not configured.</p>}
      {error && <p role="alert">{error}</p>}
      {state && !live && <p role="alert">This link has expired.</p>}
      {live && state.cabins.map((cabin) => <div key={cabin.id}><strong>{cabin.name}: {cabin.status}</strong>
        <ul>{cabin.agents.map((agent) => <li key={agent.id}>{agent.role}: {agent.state}</li>)}</ul></div>)}
    </section>
  </main>;
}
