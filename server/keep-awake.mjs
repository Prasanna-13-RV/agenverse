import { spawn } from 'node:child_process';

const MAX_SESSION_MS = 8 * 60 * 60 * 1000;

export function activeRemoteSession(data, instanceId, now = Date.now()) {
  const started = data?.startedAt?.toMillis();
  const heartbeat = data?.heartbeatAt?.toMillis();
  const grace = data?.graceMinutes;
  return data?.enabled === true && data.instanceId === instanceId
    && Number.isFinite(started) && started <= now && now - started < MAX_SESSION_MS
    && Number.isFinite(heartbeat) && heartbeat >= started && heartbeat <= now
    && Number.isInteger(grace) && grace >= 1 && grace <= 10
    && now - heartbeat < grace * 60_000;
}

export function windowsWakeRequest() {
  if (process.platform !== 'win32') throw new Error('Remote keep-awake is only supported on Windows.');
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class AgenVerseWake { [DllImport("kernel32.dll", SetLastError=true)] public static extern uint SetThreadExecutionState(uint flags); }'
if ([AgenVerseWake]::SetThreadExecutionState([uint32]2147483649) -eq 0) { throw 'Windows rejected the keep-awake request.' }
[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()
try { [void][Console]::In.ReadLine() } finally { [void][AgenVerseWake]::SetThreadExecutionState([uint32]2147483648) }
`;
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  let errors = '';
  child.stdin.on('error', (error) => console.error('Keep-awake helper input failed:', error.message));
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (text) => { errors += text; });
  const ready = new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Windows keep-awake helper did not start in time.'));
    }, 15_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (text) => {
      output += text;
      if (output.includes('READY')) { clearTimeout(timer); resolve(); }
    });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Windows keep-awake helper exited (${code}): ${errors.trim()}`)); });
  });
  return {
    ready,
    stop: () => { child.stdin.end(); },
    onExit: (callback) => child.once('exit', callback),
  };
}

export class KeepAwake {
  constructor({ instanceId, createRequest = windowsWakeRequest, onChange = () => {}, now = Date.now }) {
    this.instanceId = instanceId;
    this.createRequest = createRequest;
    this.onChange = onChange;
    this.now = now;
    this.data = null;
    this.request = null;
    this.status = 'inactive';
    this.error = '';
    this.closed = false;
    this.failedSession = null;
    this.queue = Promise.resolve();
  }

  update(data) {
    this.data = data;
    return this.refresh();
  }

  refresh() {
    const operation = this.queue.then(async () => {
      const desired = !this.closed && activeRemoteSession(this.data, this.instanceId, this.now());
      if (!desired) {
        if (this.request) this.request.stop();
        this.request = null;
        this.setStatus('inactive');
      } else if (!this.request && this.failedSession !== this.data.sessionId) {
        let request;
        try {
          this.setStatus('starting');
          request = this.createRequest();
          this.request = request;
          request.onExit(() => {
            if (this.request !== request) return;
            this.request = null;
            this.failedSession = this.data?.sessionId;
            this.setStatus('error', 'Windows keep-awake helper stopped unexpectedly.');
          });
          await request.ready;
          if (this.request === request) this.setStatus('active');
        } catch (error) {
          request?.stop();
          this.request = null;
          this.failedSession = this.data?.sessionId;
          console.error('Remote keep-awake could not start:', error.message);
          this.setStatus('error', error.message);
        }
      }
    });
    this.queue = operation.catch((error) => console.error('Keep-awake update failed:', error.message));
    return operation;
  }

  setStatus(status, error = '') {
    if (this.status === status && this.error === error) return;
    this.status = status;
    this.error = error;
    this.onChange();
  }

  stop() {
    this.closed = true;
    return this.refresh();
  }
}
