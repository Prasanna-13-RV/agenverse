// Screenshots of the real webview bundle in Dark+ and Light+ (needs Chrome). Usage: node harness/capture.mjs <outDir>
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = process.argv[2];
if (!out) throw new Error('Usage: node harness/capture.mjs <outDir>');
mkdirSync(out, { recursive: true });
const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((path) => existsSync(path));
const page = (query) => `${new URL('./index.html', import.meta.url).href}?${query}`;
const profile = mkdtempSync(join(tmpdir(), 'agv-harness-'));
const proc = spawn(chrome ?? 'chrome', ['--headless=new', '--remote-debugging-port=9444', `--user-data-dir=${profile}`, '--allow-file-access-from-files', '--hide-scrollbars', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  let version;
  for (let i = 0; i < 60 && !version; i += 1) { await wait(200); version = await fetch('http://127.0.0.1:9444/json/version').then((r) => r.json()).catch(() => null); }
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener('open', resolve));
  let counter = 0; const pending = new Map();
  socket.addEventListener('message', (event) => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const send = (method, params = {}, sessionId) => new Promise((resolve) => { counter += 1; pending.set(counter, resolve); socket.send(JSON.stringify({ id: counter, method, params, sessionId })); });
  const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
  const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => send(method, params, sessionId);
  await call('Page.enable'); await call('Runtime.enable');
  const shots = process.argv.slice(3).length ? process.argv.slice(3) : ['dark|theme=dark|1500x900', 'light|theme=light|1500x900', 'offline|theme=dark&mode=offline|1100x700', 'narrow|theme=dark|700x900'];
  for (const shot of shots) {
    const [name, query, size] = shot.split('|');
    const [width, height] = size.split('x').map(Number);
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await call('Page.navigate', { url: page(query) });
    await wait(5500);
    const { result } = await call('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(out, `${name}.png`), Buffer.from(result.data, 'base64'));
    console.log('captured', name);
  }
  socket.close();
} finally {
  proc.kill();
  await wait(800);
  // Chrome may still hold files for a moment; a leftover temp profile is harmless.
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
}
