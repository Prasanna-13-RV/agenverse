import { useEffect, useRef, useState } from 'react';
import { doc, onSnapshot, runTransaction, serverTimestamp, updateDoc } from 'firebase/firestore';
import { onlineInstance, waitFor } from './remote-commands.js';

const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];

function gatherCandidates(pc, timeout = 5000) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') { resolve(); return; }
    const timer = setTimeout(done, timeout);
    function done() { clearTimeout(timer); pc.removeEventListener('icegatheringstatechange', check); resolve(); }
    function check() { if (pc.iceGatheringState === 'complete') done(); }
    pc.addEventListener('icegatheringstatechange', check);
  });
}

function friendly(failure) {
  if (failure?.code === 'permission-denied') return 'Only the office owner can use the laptop camera, and the laptop must be online.';
  return failure?.message || 'Something went wrong.';
}

// Owner-only live view (WebRTC, video goes directly between the devices) and single photos (through Firestore).
export function RemoteCamera({ db, officeId, user, online, features }) {
  const [status, setStatus] = useState('idle');
  const [error, setError] = useState('');
  const [photo, setPhoto] = useState(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const video = useRef(null);
  const session = useRef(null);
  const liveRef = doc(db, 'agenverseRemote', officeId, 'camera', 'live');
  const photoRef = doc(db, 'agenverseRemote', officeId, 'camera', 'photo');

  function cleanup() {
    const current = session.current;
    session.current = null;
    current?.unsubscribe?.();
    clearTimeout(current?.timer);
    current?.pc.close();
    if (video.current) video.current.srcObject = null;
    return current;
  }
  useEffect(() => () => {
    const current = cleanup();
    if (current) updateDoc(liveRef, { status: 'ended', updatedAt: serverTimestamp() }).catch(() => {});
  }, []);

  async function startLive() {
    if (session.current) return;
    setError(''); setStatus('connecting');
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const sessionId = crypto.randomUUID();
    const current = { pc, sessionId, answered: false };
    session.current = current;
    const fail = (message) => {
      if (session.current !== current) return;
      cleanup();
      setStatus('idle');
      setError(message);
    };
    try {
      pc.addTransceiver('video', { direction: 'recvonly' });
      pc.addEventListener('track', (event) => {
        if (video.current) video.current.srcObject = event.streams[0] || new MediaStream([event.track]);
      });
      pc.addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'connected') { clearTimeout(current.timer); setStatus('live'); }
        if (pc.connectionState === 'failed') fail('The video could not connect. Some office or mobile networks block direct video; try Take photo instead.');
      });
      await pc.setLocalDescription(await pc.createOffer());
      await gatherCandidates(pc);
      await runTransaction(db, async (tx) => {
        const instanceId = await onlineInstance(tx, db, officeId);
        tx.set(liveRef, { uid: user.uid, email: user.email, instanceId, sessionId, offer: pc.localDescription.sdp,
          answer: '', status: 'requested', error: '', updatedAt: serverTimestamp() });
      });
      current.timer = setTimeout(() => fail('The laptop did not answer. Keep AgenVerse open in the laptop browser and allow the camera there.'), 45_000);
      current.unsubscribe = onSnapshot(liveRef, (snapshot) => {
        const data = snapshot.data();
        if (session.current !== current || data?.sessionId !== sessionId) return;
        if (data.status === 'answered' && !current.answered) {
          current.answered = true;
          pc.setRemoteDescription({ type: 'answer', sdp: data.answer }).catch((failure) => fail(failure.message));
        } else if (data.status === 'failed') fail(data.error || 'The laptop could not start the camera.');
        else if (data.status === 'ended') { cleanup(); setStatus('idle'); setError('The live view was stopped on the laptop.'); }
      }, (failure) => fail(friendly(failure)));
    } catch (failure) {
      fail(friendly(failure));
    }
  }

  async function stopLive() {
    const current = cleanup();
    setStatus('idle');
    if (current) await updateDoc(liveRef, { status: 'ended', updatedAt: serverTimestamp() }).catch(() => {});
  }

  async function takePhoto() {
    if (photoBusy) return;
    setPhotoBusy(true); setError('');
    const requestId = crypto.randomUUID();
    try {
      await runTransaction(db, async (tx) => {
        const instanceId = await onlineInstance(tx, db, officeId);
        tx.set(photoRef, { uid: user.uid, email: user.email, instanceId, requestId, image: '', status: 'requested', error: '', updatedAt: serverTimestamp() });
      });
      const image = await waitFor(photoRef, (data) => {
        if (data?.requestId !== requestId) return null;
        if (data.status === 'ready') return { done: true, value: data.image };
        if (data.status === 'failed') return { error: data.error || 'The laptop could not take a photo.' };
        return null;
      }, 45_000, 'The laptop did not send a photo. Keep AgenVerse open in the laptop browser and allow the camera there.');
      setPhoto({ image, at: new Date() });
      // Keep the photo only on this phone.
      updateDoc(photoRef, { image: '', updatedAt: serverTimestamp() }).catch(() => {});
    } catch (failure) {
      setError(friendly(failure));
    } finally {
      setPhotoBusy(false);
    }
  }

  if (!features?.camera) {
    return <section className="card"><h2>Camera</h2>
      <p>The camera is turned off on the laptop.</p>
      <p className="hint">To use it, set <code>AGENVERSE_REMOTE_CAMERA=1</code> in the laptop's .env file and restart <code>npm start</code>. Only the office owner can see the camera.</p></section>;
  }
  const live = status !== 'idle';
  return <>
    <section className="card camera-card"><h2>Laptop camera</h2>
      <div className="camera-view" data-status={status}>
        <video ref={video} autoPlay playsInline muted aria-label="Live laptop camera" hidden={!live} />
        {!live && <p>{features.cameraReady ? 'Camera is off.' : 'Open AgenVerse in the laptop browser to use the camera.'}</p>}
        {status === 'connecting' && <span className="camera-state">Connecting…</span>}
        {status === 'live' && <span className="camera-state live">● Live</span>}
      </div>
      <div className="row">
        {live
          ? <button className="btn btn-danger" type="button" onClick={stopLive}>■ Stop camera</button>
          : <button className="btn btn-primary" type="button" disabled={!online || !features.cameraReady} onClick={startLive}>▶ Start live view</button>}
        <button className="btn" type="button" disabled={!online || !features.cameraReady || photoBusy} onClick={takePhoto}>{photoBusy ? 'Taking photo…' : '📸 Take photo'}</button>
      </div>
      {error && <p role="alert" className="banner" data-tone="error">{error}</p>}
      <p className="hint">The laptop shows a banner and its camera light turns on while you watch. Live view stops automatically after 15 minutes. Video goes directly between your phone and the laptop, not through Firebase.</p>
    </section>
    {photo && <section className="card"><h2>Last photo <small>{photo.at.toLocaleTimeString()}</small></h2>
      <img className="camera-photo" src={photo.image} alt="Photo from the laptop camera" />
      <a className="btn btn-block" href={photo.image} download={`agenverse-${photo.at.toISOString().replace(/[:.]/g, '-')}.jpg`}>Save photo</a></section>}
  </>;
}
