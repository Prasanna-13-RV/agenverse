import { spawn } from 'node:child_process';

const MAX_SESSION_MS = 8 * 60 * 60 * 1000;
const SLEEP_WINDOW_MS = 2 * 60_000;
const SLEEP_DELAY_MS = 3_000;

// Stays active until the phone presses Off; the eight-hour cap is a safety net if the phone is lost.
export function activeRemoteSession(data, instanceId, now = Date.now()) {
  const started = data?.startedAt?.toMillis();
  return data?.enabled === true && data.sleep !== true && data.instanceId === instanceId
    && Number.isFinite(started) && started <= now && now - started < MAX_SESSION_MS;
}

// A fresh Off command for this running laptop. Old commands (e.g. after a restart) are ignored.
export function sleepRequested(data, instanceId, now = Date.now()) {
  const at = data?.updatedAt?.toMillis();
  return data?.sleep === true && data.enabled === false && data.instanceId === instanceId
    && typeof data.sessionId === 'string' && Number.isFinite(at) && Math.abs(now - at) < SLEEP_WINDOW_MS;
}

export function runPowerShell(script, label) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let output = '';
    let errors = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (text) => { output += text; });
    child.stderr.on('data', (text) => { errors += text; });
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve(output.trim())
      : reject(new Error(`${label} failed (${code}): ${errors.trim().split(/\r?\n/)[0] || 'no details'}`))));
  });
}

// Locks Windows. Running programs (including agents started from the phone) keep working.
export function windowsLock() {
  if (process.platform !== 'win32') return Promise.reject(new Error('Locking is only supported on Windows.'));
  return runPowerShell(`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class AgenVerseLock { [DllImport("user32.dll", SetLastError=true)] public static extern bool LockWorkStation(); }'
if (-not [AgenVerseLock]::LockWorkStation()) { throw 'Windows refused to lock.' }
'LOCKED'
`, 'Windows lock');
}

// Locks Windows, then sleeps. SYSTEM_POWER_CAPABILITIES byte 5 = S3 sleep, 6 = S4 hibernate, 8 = hibernation
// file present. Modern Standby laptops have no S3 and no supported API to enter standby, so they hibernate.
export function windowsSleep() {
  if (process.platform !== 'win32') return Promise.reject(new Error('Remote sleep is only supported on Windows.'));
  return runPowerShell(`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class AgenVersePower { [DllImport("powrprof.dll")] public static extern bool GetPwrCapabilities(byte[] caps); [DllImport("user32.dll")] public static extern bool LockWorkStation(); }'
Add-Type -AssemblyName System.Windows.Forms
$caps = New-Object byte[] 76
if (-not [AgenVersePower]::GetPwrCapabilities($caps)) { throw 'Unable to read the power capabilities.' }
if ($caps[5] -ne 0) { $state = [System.Windows.Forms.PowerState]::Suspend; $result = 'SLEPT' }
elseif ($caps[6] -ne 0 -and $caps[8] -ne 0) { $state = [System.Windows.Forms.PowerState]::Hibernate; $result = 'HIBERNATED' }
else { throw 'This laptop supports neither sleep nor hibernate. Enable hibernate with: powercfg /hibernate on' }
[void][AgenVersePower]::LockWorkStation()
Start-Sleep -Milliseconds 500
if (-not [System.Windows.Forms.Application]::SetSuspendState($state, $false, $false)) { throw 'Windows refused the request.' }
$result
`, 'Windows sleep');
}
export function windowsWakeRequest() {
  if (process.platform !== 'win32') throw new Error('Remote keep-awake is only supported on Windows.');
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class AgenVerseWake { [DllImport("kernel32.dll", SetLastError=true)] public static extern uint SetThreadExecutionState(uint flags); }'
# ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
if ([AgenVerseWake]::SetThreadExecutionState([uint32]2147483651) -eq 0) { throw 'Windows rejected the keep-awake request.' }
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
  constructor({ instanceId, createRequest = windowsWakeRequest, sleep = windowsSleep, sleepDelay = SLEEP_DELAY_MS, onChange = () => {}, now = Date.now }) {
    this.instanceId = instanceId;
    this.createRequest = createRequest;
    this.sleep = sleep;
    this.sleepDelay = sleepDelay;
    this.sleptSession = null;
    this.sleepFailed = false;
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
        if (!this.closed && sleepRequested(this.data, this.instanceId, this.now()) && this.sleptSession !== this.data.sessionId) {
          this.sleptSession = this.data.sessionId;
          this.setStatus('sleeping');
          // Give the relay a moment to tell the phone before the network drops.
          await new Promise((resolve) => setTimeout(resolve, this.sleepDelay));
          try {
            const result = await this.sleep();
            console.log(`Remote Off: laptop resumed from ${result === 'HIBERNATED' ? 'hibernate' : 'sleep'}.`);
            this.setStatus('inactive');
          } catch (error) {
            console.error('Remote sleep failed:', error.message);
            this.sleepFailed = true;
            this.setStatus('error', error.message);
          }
        } else if (!this.sleepFailed) {
          this.setStatus('inactive');
        }
      } else if (!this.request && this.failedSession !== this.data.sessionId) {
        this.sleepFailed = false;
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
