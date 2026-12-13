import { createRoot } from 'react-dom/client';
import { App } from './App.jsx';
import '../app.css';

const root = createRoot(document.getElementById('root'));
if (import.meta.env.VITE_AGENVERSE_REMOTE === '1') {
  const entry = location.hash.startsWith('#view=')
    ? import('./GuestOffice.jsx').then(({ GuestOffice }) => <GuestOffice />)
    : location.hash === '#request-access'
      ? import('./RequestAccess.jsx').then(({ RequestAccess }) => <RequestAccess />)
      : import('./RemoteOffice.jsx').then(({ RemoteOffice }) => <RemoteOffice />);
  entry
    .then((page) => root.render(page))
    .catch((error) => root.render(<main role="alert">Remote office could not start: {error.message}</main>));
  if ('serviceWorker' in navigator && window.isSecureContext && !import.meta.env.DEV) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch((error) => console.warn('Install support unavailable:', error.message));
    });
  }
} else {
  root.render(<App />);
}
