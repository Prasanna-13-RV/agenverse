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

export async function writeJsonFile(fileName, value) {
  const directory = getAppDataDirectory();
  await mkdir(directory, { recursive: true });
  const destination = join(directory, fileName);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  await rename(temporary, destination);
}
