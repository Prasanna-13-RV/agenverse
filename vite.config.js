import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const values = {
    VITE_FIREBASE_API_KEY: env.VITE_FIREBASE_API_KEY || env.AGENVERSE_FIREBASE_WEB_API_KEY,
    VITE_FIREBASE_AUTH_DOMAIN: env.VITE_FIREBASE_AUTH_DOMAIN || env.AGENVERSE_FIREBASE_AUTH_DOMAIN,
    VITE_FIREBASE_PROJECT_ID: env.VITE_FIREBASE_PROJECT_ID || env.AGENVERSE_FIREBASE_PROJECT_ID,
    VITE_FIREBASE_APP_ID: env.VITE_FIREBASE_APP_ID || env.AGENVERSE_FIREBASE_APP_ID,
    VITE_AGENVERSE_REMOTE_OFFICE_ID: env.VITE_AGENVERSE_REMOTE_OFFICE_ID || env.AGENVERSE_REMOTE_OFFICE_ID,
    VITE_AGENVERSE_REMOTE: mode === 'remote' ? '1' : env.VITE_AGENVERSE_REMOTE,
  };
  return {
    plugins: [react()],
    define: Object.fromEntries(Object.entries(values)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [`import.meta.env.${key}`, JSON.stringify(value)])),
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      // Big libraries get their own long-lived chunks: a redeploy then re-downloads only the app code, and the
      // phone's service worker keeps three.js and Firebase cached.
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              { name: 'three', test: /[\\/]node_modules[\\/]three[\\/]/, priority: 3 },
              { name: 'firebase', test: /[\\/]node_modules[\\/](firebase|@firebase)[\\/]/, priority: 2 },
              { name: 'react', test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 1 },
            ],
          },
        },
      },
      // three.js is one vendor library (~550 kB minified, ~140 kB gzipped) loaded only with the 3D office.
      chunkSizeWarningLimit: 700,
    },
  };
});
