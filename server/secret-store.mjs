import { spawn } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

const powershellScript = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Security',
  '$parts = [Console]::In.ReadToEnd().Split([char[]]@([char]10), 2)',
  "if ($parts.Length -ne 2) { throw 'Invalid protected-data request' }",
  '$secretBytes = [Convert]::FromBase64String($parts[1].Trim())',
  "if ($parts[0].Trim() -eq 'protect') {",
  '  $result = [Security.Cryptography.ProtectedData]::Protect($secretBytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
  "} elseif ($parts[0].Trim() -eq 'unprotect') {",
  '  $result = [Security.Cryptography.ProtectedData]::Unprotect($secretBytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
  "} else { throw 'Invalid protected-data operation' }",
  '[Console]::Out.Write([Convert]::ToBase64String($result))',
].join('; ');

export function getAppDataDirectory() {
  return process.env.AGENVERSE_DATA_DIR || join(process.env.LOCALAPPDATA || homedir(), 'AgenVerse');
}

export function protectForCurrentUser(value, operation) {
  if (process.platform !== 'win32') {
    return Promise.reject(new Error('DPAPI credential protection is available only on Windows.'));
  }
  if (operation !== 'protect' && operation !== 'unprotect') {
    return Promise.reject(new Error('Unsupported credential-protection operation.'));
  }

  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', powershellScript], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.once('error', () => reject(new Error('Unable to start Windows DPAPI protection.')));
    child.once('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Windows DPAPI protection failed${stderr.length ? `: ${Buffer.concat(stderr).toString('utf8').trim()}` : '.'}`));
        return;
      }
      const result = Buffer.concat(stdout).toString('utf8').trim();
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(result)) {
        reject(new Error('Windows DPAPI returned an invalid result.'));
        return;
      }
      resolve(operation === 'unprotect' ? Buffer.from(result, 'base64').toString('utf8') : result);
    });
    child.stdin.end(`${operation}\n${Buffer.from(value, operation === 'protect' ? 'utf8' : 'base64').toString('base64')}`);
  });
}

export class SecretStore {
  constructor({ directory = getAppDataDirectory(), transform = protectForCurrentUser } = {}) {
    this.directory = directory;
    this.filePath = join(directory, 'credentials.json');
    this.transform = transform;
  }

  async has(key) {
    const values = await this.#read();
    return Object.hasOwn(values, key);
  }

  async set(key, secret) {
    if (!/^[a-z][a-z0-9-]{0,40}$/.test(key)) throw new Error('Invalid credential key.');
    if (typeof secret !== 'string' || secret.length === 0 || secret.length > 16_384) {
      throw new Error('Credential must contain between 1 and 16,384 characters.');
    }

    const values = await this.#read();
    values[key] = await this.transform(secret, 'protect');
    await this.#write(values);
  }

  async get(key) {
    const values = await this.#read();
    if (!Object.hasOwn(values, key)) return null;
    return this.transform(values[key], 'unprotect');
  }

  async delete(key) {
    const values = await this.#read();
    if (!Object.hasOwn(values, key)) return;
    delete values[key];
    await this.#write(values);
  }

  async #read() {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, 'utf8'));
      if (parsed.version !== 1 || typeof parsed.credentials !== 'object' || parsed.credentials === null || Array.isArray(parsed.credentials)) {
        throw new Error('Stored credentials have an unsupported format.');
      }
      return parsed.credentials;
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  }

  async #write(credentials) {
    await mkdir(this.directory, { recursive: true });
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, JSON.stringify({ version: 1, credentials }), { encoding: 'utf8', mode: 0o600 });
    await rename(temporaryPath, this.filePath);
  }
}
