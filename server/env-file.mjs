import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Reads KEY=VALUE lines from .env files in `directory`, in the same order Vite uses for production: .env, then
// .env.production, then .env.local. Later files win. Values may be wrapped in single or double quotes. Used by the
// production launcher so the server does not need Vite at runtime (the Docker image installs production deps only).
export function parseEnvText(text) {
  const values = {};
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2];
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.endsWith(quote) && value.length >= 2) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '').trim();
    values[match[1]] = value;
  }
  return values;
}

export function loadEnvFiles(directory, read = (path) => readFileSync(path, 'utf8')) {
  const merged = {};
  for (const name of ['.env', '.env.production', '.env.local']) {
    let text;
    try { text = read(join(directory, name)); } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    Object.assign(merged, parseEnvText(text));
  }
  return merged;
}
