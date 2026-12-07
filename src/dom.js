// Tiny DOM helpers. Text is always assigned through textContent, never parsed as HTML.
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function clear(node) {
  node.replaceChildren();
  return node;
}

export function autoSizeTextarea(node) {
  const resize = () => {
    if (!node.isConnected || node.getClientRects().length === 0) return;
    node.style.height = 'auto';
    node.style.height = `${node.scrollHeight + node.offsetHeight - node.clientHeight}px`;
  };
  node.addEventListener('input', resize);
  return resize;
}

export async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  if (response.status === 401) {
    location.assign('/login.html');
    throw new Error('Please sign in again.');
  }
  let payload = null;
  try { payload = await response.json(); } catch { /* empty body */ }
  if (!response.ok) throw new Error(payload?.error || `Request failed (${response.status}).`);
  return payload;
}

// Subscribes to the live cabin snapshot stream and falls back to polling if the stream drops.
export function watchCabins(onState, onStatus = () => {}) {
  let source = null;
  let timer = null;
  let closed = false;
  const poll = async () => {
    try { onState(await api('/api/cabins/state')); onStatus('polling'); } catch (error) { onStatus('offline', error); }
  };
  const connect = () => {
    if (closed) return;
    source = new EventSource('/api/cabins/stream');
    source.onmessage = (event) => {
      clearInterval(timer);
      timer = null;
      try { onState(JSON.parse(event.data)); onStatus('live'); } catch (error) { console.error('Bad cabin update', error); }
    };
    source.onerror = () => {
      source?.close();
      onStatus('reconnecting');
      if (!timer) timer = setInterval(poll, 4000);
      setTimeout(connect, 5000);
    };
  };
  connect();
  void poll();
  return () => { closed = true; source?.close(); clearInterval(timer); };
}

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

// Lets a textarea accept pasted screenshots, dropped files and an Attach button; the tray shows removable thumbnails.
export function createImageTray(textarea, onMessage = () => {}) {
  const images = [];
  const tray = h('div', { class: 'tray', 'aria-live': 'polite' });
  const picker = h('input', { type: 'file', accept: IMAGE_TYPES.join(','), multiple: true, hidden: true, tabindex: -1 });
  const attach = h('button', { class: 'btn btn-small', type: 'button', title: 'Attach images (you can also paste or drop them)', onClick: () => picker.click() }, '📎 Attach image');
  let counter = 0;

  function render() {
    clear(tray);
    for (const image of images) {
      tray.append(h('figure', { class: 'thumb' },
        h('img', { src: `data:${image.mimeType};base64,${image.data}`, alt: image.name }),
        h('button', { type: 'button', 'aria-label': `Remove ${image.name}`, onClick: () => { images.splice(images.indexOf(image), 1); render(); } }, '×')));
    }
  }

  function read(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
      reader.onerror = () => reject(new Error('The image could not be read.'));
      reader.readAsDataURL(file);
    });
  }

  async function add(file) {
    if (!IMAGE_TYPES.includes(file.type)) { onMessage('Only PNG, JPEG, GIF and WebP images can be attached.'); return; }
    if (file.size > MAX_IMAGE_BYTES) { onMessage('Each image must be under 5 MB.'); return; }
    if (images.length >= MAX_IMAGES) { onMessage(`You can attach up to ${MAX_IMAGES} images.`); return; }
    counter += 1;
    const extension = file.type.split('/')[1].replace('jpeg', 'jpg');
    const name = file.name && file.name !== 'image.png' ? file.name : `pasted-${counter}.${extension}`;
    try {
      images.push({ name, mimeType: file.type, data: await read(file) });
      render();
      onMessage('');
    } catch (error) { onMessage(error.message); }
  }

  textarea.addEventListener('paste', (event) => {
    const files = [...(event.clipboardData?.files || [])].filter((file) => file.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    files.forEach(add);
  });
  textarea.addEventListener('dragover', (event) => { if ([...(event.dataTransfer?.items || [])].some((item) => item.kind === 'file')) event.preventDefault(); });
  textarea.addEventListener('drop', (event) => {
    const files = [...(event.dataTransfer?.files || [])].filter((file) => file.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    files.forEach(add);
  });
  picker.addEventListener('change', () => { [...picker.files].forEach(add); picker.value = ''; });

  return {
    el: h('div', { class: 'tray-wrap' }, tray, picker),
    attachButton: attach,
    get images() { return images.map(({ name, mimeType, data }) => ({ name, mimeType, data })); },
    clear() { images.length = 0; render(); },
  };
}

export const STATE_LABEL = { idle: 'Idle', working: 'Working', waiting: 'Needs you', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
export const MISSION_LABEL = {
  idle: 'Idle', starting: 'Starting', running: 'Working', review: 'Review changes', completed: 'Completed', failed: 'Failed', stopped: 'Stopped', interrupted: 'Interrupted',
};

export function shortModel(model) {
  return model ? String(model).replace(/^claude-/, '').replace(/^gpt-/, 'GPT ') : '—';
}

export function timeAgo(iso) {
  if (!iso) return '—';
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatTokens(tokens) {
  const total = (tokens?.input || 0) + (tokens?.output || 0);
  return total ? `${total.toLocaleString()} tokens` : '—';
}
