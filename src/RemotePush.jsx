import { useEffect, useState } from 'react';
import { deleteDoc, doc, serverTimestamp, setDoc } from 'firebase/firestore';

const supported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification === 'function';
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

function keyBytes(base64) {
  const padded = `${base64}${'='.repeat((4 - (base64.length % 4)) % 4)}`.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

// Background alerts: approvals, questions and finished tasks arrive even when the app is closed.
export function RemotePush({ db, officeId, user, features }) {
  const [state, setState] = useState('checking');
  const [error, setError] = useState('');
  const ref = doc(db, 'agenverseRemote', officeId, 'pushSubscriptions', user.uid);
  useEffect(() => {
    if (!supported) { setState('unsupported'); return; }
    navigator.serviceWorker.getRegistration().then((registration) => registration?.pushManager.getSubscription())
      .then((subscription) => setState(subscription ? 'on' : Notification.permission === 'denied' ? 'blocked' : 'off'))
      .catch(() => setState('off'));
  }, []);
  async function enable() {
    setError('');
    try {
      if (!features.pushKey) throw new Error('The laptop has not published a push key yet. Restart it with the latest version and make sure it is online.');
      if (await Notification.requestPermission() !== 'granted') { setState('blocked'); return; }
      const registration = await navigator.serviceWorker.ready;
      const old = await registration.pushManager.getSubscription();
      if (old) await old.unsubscribe();
      const subscription = (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(features.pushKey) })).toJSON();
      await setDoc(ref, { uid: user.uid, email: user.email, endpoint: subscription.endpoint, p256dh: subscription.keys.p256dh, auth: subscription.keys.auth, updatedAt: serverTimestamp() });
      setState('on');
    } catch (failure) { setError(`Notifications could not be turned on: ${failure.message}`); }
  }
  async function disable() {
    setError('');
    try {
      const subscription = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      await subscription?.unsubscribe();
      await deleteDoc(ref);
      setState('off');
    } catch (failure) { setError(failure.message); }
  }
  return <section className="card"><h2>Notifications {state === 'on' && <small>On</small>}</h2>
    <p className="hint">Get an alert when an agent needs you or a task finishes (with its outcome), even when this app is closed.</p>
    {state === 'unsupported' && <p className="hint">{isIos() && !standalone() ? 'On iPhone, first add AgenVerse to your Home Screen (Share → Add to Home Screen), then open it from there.' : 'This browser does not support push notifications.'}</p>}
    {state === 'blocked' && <p className="hint">Notifications are blocked for this site. Allow them in the browser or phone settings, then try again.</p>}
    {state === 'off' && <button className="btn btn-primary btn-block" type="button" onClick={enable}>🔔 Turn on notifications</button>}
    {state === 'on' && <button className="btn btn-block" type="button" onClick={disable}>Turn off on this phone</button>}
    {error && <p role="alert" className="banner" data-tone="error">{error}</p>}
    <details className="how"><summary>How it works</summary><p>The laptop sends alerts straight to your phone&apos;s push service; the text is encrypted so only this phone can read it. Alerts stop while the laptop is asleep or offline.</p></details>
  </section>;
}
