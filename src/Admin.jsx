import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { PageHeader } from './Layout.jsx';

export function AdminPage() {
  const [mode, setMode] = useState(null);
  const [users, setUsers] = useState([]);
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    const result = await api('/api/admin/users');
    setUsers(result.users);
  }, []);
  useEffect(() => {
    fetch('/api/auth/config').then((response) => response.json()).then((config) => {
      setMode(config.mode);
      if (config.mode === 'firebase') void refresh().catch((error) => setMessage(error.message));
    }).catch(() => setMode('unknown'));
  }, [refresh]);
  if (mode === 'local') {
    return <><PageHeader active="" /><main className="page"><h1>Administrator</h1><p className="lead">User approvals are managed when AgenVerse runs with Firebase sign-in (AGENVERSE_AUTH_MODE=firebase). This local office has a single access code and no user accounts to approve.</p></main></>;
  }

  const approve = async (event) => {
    event.preventDefault();
    setBusy(true); setMessage('');
    try {
      await api('/api/admin/users', { method: 'POST', body: { email } });
      setEmail('');
      await refresh();
      setMessage('Office access approved for this account.');
    } catch (error) { setMessage(error.message); } finally { setBusy(false); }
  };
  const changeAccess = async (user) => {
    setBusy(true); setMessage('');
    try {
      await api('/api/admin/users/action', { method: 'POST', body: {
        uid: user.email, action: user.approved ? 'revoke-office' : 'grant-office',
      } });
      await refresh();
      setMessage('Office access updated.');
    } catch (error) { setMessage(error.message); } finally { setBusy(false); }
  };
  return <>
    <PageHeader active="admin" />
    <main className="page">
      <h1>Administrator</h1>
      <p className="lead">Confirm each person's identity through a trusted channel before approving their account. Email addresses are not verified by AgenVerse.</p>
      <section className="section">
        <h2>Approve an email</h2>
        <p className="activity">The user must first register and sign in to request access.</p>
        <form onSubmit={approve}>
          <div className="field"><label htmlFor="admin-email">Worldline email</label><input id="admin-email" type="email" required autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} /></div>
          <button className="btn btn-primary" type="submit" disabled={busy}>Approve</button>
        </form>
      </section>
      <section className="section">
        <h2>Office access</h2>
        {users.map((user) => <div className="admin-user" key={user.email}>
          <strong>{user.email}</strong> <span className="chip">{user.approved ? 'Approved' : 'Not approved'}</span>
          {user.uid && <p className="activity">Firebase UID: {user.uid}</p>}
          {user.requested && <p className="activity">Registration request received.</p>}
          <button className="btn btn-small" type="button" disabled={busy} onClick={() => changeAccess(user)}>
            {user.approved ? 'Revoke office access' : 'Grant office access'}
          </button>
        </div>)}
      </section>
      <p role="status">{message}</p>
    </main>
  </>;
}
