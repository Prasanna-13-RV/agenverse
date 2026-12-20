import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { getAppDataDirectory } from './secret-store.mjs';

export async function readJsonFile(fileName, defaultValue) {
  try {
    return JSON.parse(await readFile(join(getAppDataDirectory(), fileName), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return structuredClone(defaultValue);
    throw error;
  }
}

// Windows refuses to replace a file another process has open for a moment (antivirus, a reader). Retry briefly.
export async function replaceFile(temporary, destination, { attempts = 6, delayMs = 40 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(temporary, destination);
      return;
    } catch (error) {
      const busy = error.code === 'EPERM' || error.code === 'EBUSY' || error.code === 'EACCES';
      if (!busy || attempt >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
    }
  }
}

export async function writeJsonFile(fileName, value) {
  const directory = getAppDataDirectory();
  await mkdir(directory, { recursive: true });
  const destination = join(directory, fileName);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  await replaceFile(temporary, destination);
}
