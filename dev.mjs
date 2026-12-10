import { loadEnv } from 'vite';

for (const [key, value] of Object.entries(loadEnv('development', process.cwd(), ''))) {
  if (process.env[key] === undefined) process.env[key] = value;
}

process.env.AGENVERSE_DEV = '1';
await import('./server.mjs');
