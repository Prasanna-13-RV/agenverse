import { useEffect, useState } from 'react';

export function AdminLink() {
  const [profile, setProfile] = useState(null);
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const config = await fetch('/api/auth/config');
        if (!config.ok) throw new Error('Unable to check authentication settings.');
        if ((await config.json()).mode !== 'firebase') return;
        const session = await fetch('/api/auth/session');
        if (!session.ok) throw new Error('Unable to check administrator access.');
        if (active) setProfile((await session.json()).profile);
      } catch (error) {
        console.error('Unable to load administrator navigation:', error.message);
      }
    };
    void load();
    return () => { active = false; };
  }, []);
  const logout = async () => {
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!response.ok) throw new Error('Unable to sign out.');
      location.assign('/login.html');
    } catch (error) {
      window.alert(error.message);
    }
  };
  if (!profile) return null;
  return <>{profile.role === 'admin' && <a href="/admin.html">Admin</a>}<button className="btn btn-small" type="button" onClick={logout}>Sign out</button></>;
}
