import { loadEnvFiles } from './server/env-file.mjs';

// Production launcher. Values already set in the environment (the shell, Docker's env_file) win over the .env files.
for (const [key, value] of Object.entries(loadEnvFiles(process.cwd()))) {
  if (process.env[key] === undefined) process.env[key] = value;
}

await import('./server.mjs');
