import { useState } from 'react';
import QRCode from 'qrcode';
import { api } from './api.js';

export function ShareOffice() {
  const [share, setShare] = useState(null);
  const [image, setImage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function create() {
    setBusy(true);
    setError('');
    try {
      const result = await api('/api/remote/share', { method: 'POST', body: {} });
      setShare(result);
      setImage(await QRCode.toDataURL(result.url, { width: 240, margin: 2 }));
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  async function revoke() {
    setBusy(true);
    setError('');
    try { await api('/api/remote/share', { method: 'DELETE' }); setShare(null); setImage(''); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  return <div className="share-office">
    <button className="btn" type="button" disabled={busy} onClick={create}>Share read-only QR</button>
    {(share || error) && <div className="share-popover">
      {share && <>
        <p>Anyone with this link can view compact office status until {new Date(share.expiresAt).toLocaleTimeString()}. Do not share confidential information.</p>
        {image && <img src={image} alt="QR code for the read-only office" width="240" height="240" />}
        <p><a href={share.url} target="_blank" rel="noreferrer">Open read-only office</a></p>
        <button className="btn btn-small" type="button" disabled={busy} onClick={revoke}>Revoke link</button>
      </>}
      {error && <p role="alert">{error}</p>}
      <button className="btn btn-small" type="button" onClick={() => { setShare(null); setImage(''); setError(''); }}>Close</button>
    </div>}
  </div>;
}
