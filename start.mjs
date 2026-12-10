import { loadEnv } from 'vite';

for (const [key, value] of Object.entries(loadEnv('production', process.cwd(), ''))) {
  if (process.env[key] === undefined) process.env[key] = value;
}

await import('./server.mjs');
