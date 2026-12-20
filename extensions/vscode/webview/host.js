// The webview's only line to the outside: messages to and from the VS Code extension host.
// It never talks to the network. The host holds the access token and performs every request.
const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage() {}, getState: () => undefined, setState() {} };

let nextId = 1;
const calls = new Map();
const listeners = new Set();

window.addEventListener('message', (event) => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  if (message.type === 'rpc-result' || message.type === 'confirm-result') {
    const call = calls.get(message.id);
    if (!call) return;
    calls.delete(message.id);
    if (message.type === 'confirm-result') call.resolve(message.accepted);
    else if (message.ok) call.resolve(message.data);
    else call.reject(new Error(message.error));
    return;
  }
  for (const listener of listeners) listener(message);
});

function request(message) {
  return new Promise((resolve, reject) => {
    const id = nextId;
    nextId += 1;
    calls.set(id, { resolve, reject });
    vscode.postMessage({ ...message, id });
  });
}

export const host = {
  ready: () => vscode.postMessage({ type: 'ready' }),
  rpc: (method, path, body) => request({ type: 'rpc', method, path, body }),
  confirm: (message) => request({ type: 'confirm', message }),
  command: (command, args) => vscode.postMessage({ type: 'command', command, args }),
  on(listener) { listeners.add(listener); return () => listeners.delete(listener); },
};
