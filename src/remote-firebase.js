import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};
export const officeId = import.meta.env.VITE_AGENVERSE_REMOTE_OFFICE_ID;
export const configured = Object.values(config).every(Boolean) && /^[a-zA-Z0-9_-]{1,64}$/.test(officeId || '');
const app = configured ? initializeApp(config, 'agenverse-remote-web') : null;
export const auth = app ? getAuth(app) : null;
export const db = app ? getFirestore(app) : null;
