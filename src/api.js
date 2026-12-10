import { useEffect, useRef, useState } from 'react';

export async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  if (response.status === 401) {
    location.assign('/login.html');
    throw new Error('Please sign in again.');
  }
  let payload = null;
  try { payload = await response.json(); } catch {}
  if (!response.ok) throw new Error(payload?.error || `Request failed (${response.status}).`);
  return payload;
}

export function useCabins() {
  const [state, setState] = useState({ cabins: [], questions: [], approvals: [], activity: [] });
  const [connection, setConnection] = useState('connecting');

  useEffect(() => {
    let source;
    let pollTimer;
    let reconnectTimer;
    let closed = false;
    let updateVersion = 0;

    const poll = async () => {
      const version = ++updateVersion;
      try {
        const snapshot = await api('/api/cabins/state');
        if (closed || version !== updateVersion) return;
        setState(snapshot);
        setConnection('polling');
      } catch {
        if (closed || version !== updateVersion) return;
        setConnection('offline');
      }
    };

    const connect = () => {
      if (closed) return;
      source = new EventSource('/api/cabins/stream');
      source.onmessage = (event) => {
        clearInterval(pollTimer);
        pollTimer = null;
        try {
          const snapshot = JSON.parse(event.data);
          updateVersion += 1;
          setState(snapshot);
          setConnection('live');
        } catch (error) {
          console.error('Bad cabin update', error);
        }
      };
      source.onerror = () => {
        source?.close();
        setConnection('reconnecting');
        if (!pollTimer) {
          void poll();
          pollTimer = setInterval(poll, 4000);
        }
        reconnectTimer = setTimeout(connect, 5000);
      };
    };

    connect();
    void poll();
    return () => {
      closed = true;
      source?.close();
      clearInterval(pollTimer);
      clearTimeout(reconnectTimer);
    };
  }, []);

  return { state, connection };
}

export function useExternalSessions(interval = 6000) {
  const [sessions, setSessions] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let closed = false;
    const refresh = async () => {
      try {
        const result = await api('/api/external-sessions');
        if (!closed) {
          setSessions(result.sessions);
          setError('');
        }
      } catch (failure) {
        if (!closed) setError(failure.message);
      }
    };
    void refresh();
    const timer = setInterval(refresh, interval);
    return () => {
      closed = true;
      clearInterval(timer);
    };
  }, [interval]);

  return { sessions, error };
}

export const STATE_LABEL = { idle: 'Idle', working: 'Working', waiting: 'Needs you', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
export const MISSION_LABEL = {
  idle: 'Idle', starting: 'Starting', running: 'Working', review: 'Review changes', completed: 'Completed', failed: 'Failed', stopped: 'Stopped', interrupted: 'Interrupted',
};

export function shortModel(model) {
  return model ? String(model).replace(/^claude-/, '').replace(/^gpt-/, 'GPT ') : '—';
}

export function timeAgo(iso) {
  if (!iso) return '—';
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatTokens(tokens) {
  const total = (tokens?.input || 0) + (tokens?.output || 0);
  return total ? `${total.toLocaleString()} tokens` : '—';
}

export function useImageAttachments() {
  const [images, setImages] = useState([]);
  const imagesRef = useRef(images);
  const [message, setMessage] = useState('');
  const types = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
  const add = async (files) => {
    for (const file of files) {
      if (!types.includes(file.type)) { setMessage('Only PNG, JPEG, GIF and WebP images can be attached.'); continue; }
      if (file.size > 5 * 1024 * 1024) { setMessage('Each image must be under 5 MB.'); continue; }
      if (imagesRef.current.length >= 4) { setMessage('You can attach up to 4 images.'); break; }
      try {
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
          reader.onerror = () => reject(new Error('The image could not be read.'));
          reader.readAsDataURL(file);
        });
        if (imagesRef.current.length >= 4) {
          setMessage('You can attach up to 4 images.');
          break;
        }
        const next = [...imagesRef.current, {
          name: file.name || 'pasted-image.png',
          mimeType: file.type,
          data,
        }].slice(0, 4);
        imagesRef.current = next;
        setImages(next);
        setMessage('');
      } catch (error) {
        setMessage(error.message);
      }
    }
  };
  const remove = (name) => {
    imagesRef.current = imagesRef.current.filter((image) => image.name !== name);
    setImages(imagesRef.current);
  };
  const clear = () => { imagesRef.current = []; setImages([]); setMessage(''); };
  return { images, message, add, remove, clear };
}
