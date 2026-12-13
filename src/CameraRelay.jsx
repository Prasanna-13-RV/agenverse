import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];

function cameraError(error) {
  if (error?.name === 'NotAllowedError') return 'Camera permission is blocked in the laptop browser. Allow the camera for AgenVerse and try again.';
  if (error?.name === 'NotFoundError') return 'No camera was found on the laptop.';
  if (error?.name === 'NotReadableError') return 'The laptop camera is in use by another app.';
  return String(error?.message || 'The laptop camera could not start.').slice(0, 300);
}

// Waits for all network candidates so the answer can be sent in one Firestore write.
function gatherCandidates(pc, timeout = 5000) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') { resolve(); return; }
    const timer = setTimeout(done, timeout);
    function done() {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    }
    function check() { if (pc.iceGatheringState === 'complete') done(); }
    pc.addEventListener('icegatheringstatechange', check);
  });
}

async function capturePhoto() {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
  try {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    // Give the camera a moment to adjust its exposure.
    await new Promise((resolve) => setTimeout(resolve, 700));
    const width = video.videoWidth || 640;
    const height = video.videoHeight || 480;
    const scale = Math.min(1, 640 / width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.6);
  } finally {
    stream.getTracks().forEach((track) => track.stop());
  }
}

// Serves the laptop camera to the owner's phone. The camera is only used while a request is active,
// and a banner on this page always shows when it is being viewed.
export function CameraRelay({ toast }) {
  const [live, setLive] = useState(null);
  const peer = useRef(null);
  const notify = useRef(toast);
  notify.current = toast;

  useEffect(() => {
    if (!navigator.mediaDevices?.getUserMedia || typeof EventSource === 'undefined' || typeof RTCPeerConnection === 'undefined') return undefined;
    const reply = (body) => api('/api/remote/camera/reply', { method: 'POST', body }).catch(() => {});
    const stop = () => {
      const current = peer.current;
      peer.current = null;
      current?.stream?.getTracks().forEach((track) => track.stop());
      current?.pc.close();
      setLive(null);
    };
    const startLive = async (message) => {
      stop();
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      const current = { id: message.sessionId, pc, stream: null };
      peer.current = current;
      try {
        current.stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { max: 15 } }, audio: false,
        });
        if (peer.current !== current) throw new Error('The request was replaced.');
        current.stream.getTracks().forEach((track) => pc.addTrack(track, current.stream));
        pc.addEventListener('connectionstatechange', () => {
          if (['failed', 'closed'].includes(pc.connectionState) && peer.current === current) {
            stop();
            api('/api/remote/camera/end', { method: 'POST', body: {} }).catch(() => {});
          }
        });
        await pc.setRemoteDescription({ type: 'offer', sdp: message.offer });
        await pc.setLocalDescription(await pc.createAnswer());
        await gatherCandidates(pc);
        setLive({ viewer: message.viewer || 'your phone' });
        await reply({ id: message.id, answer: pc.localDescription.sdp });
      } catch (error) {
        if (peer.current === current) stop();
        else { current.stream?.getTracks().forEach((track) => track.stop()); pc.close(); }
        await reply({ id: message.id, error: cameraError(error) });
      }
    };
    const takePhoto = async (message) => {
      try {
        const image = await capturePhoto();
        await reply({ id: message.id, image });
        notify.current?.(`A camera photo was taken from ${message.viewer || 'your phone'}.`);
      } catch (error) {
        await reply({ id: message.id, error: cameraError(error) });
      }
    };
    const source = new EventSource('/api/remote/camera/stream');
    source.onmessage = (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.type === 'state' && !message.enabled) source.close();
      else if (message.type === 'live') void startLive(message);
      else if (message.type === 'photo') void takePhoto(message);
      else if (message.type === 'end' && peer.current?.id === message.sessionId) stop();
    };
    return () => { source.close(); stop(); };
  }, []);

  if (!live) return null;
  const end = () => {
    api('/api/remote/camera/end', { method: 'POST', body: {} }).catch(() => {});
    peer.current?.stream?.getTracks().forEach((track) => track.stop());
    peer.current?.pc.close();
    peer.current = null;
    setLive(null);
  };
  return <div className="camera-banner" role="alert">
    <span className="camera-dot" aria-hidden="true" />
    <span>The camera is being viewed from {live.viewer}.</span>
    <button className="btn btn-small btn-danger" type="button" onClick={end}>Stop camera</button>
  </div>;
}
