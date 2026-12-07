// Desktop notifications through the browser's Notification API. They work while the AgenVerse tab is open
// (even in the background or minimised); a closed tab cannot notify.
const KEY = 'agenverse.notify';
const supported = typeof Notification === 'function';

export function createNotifier({ onClick = () => {} } = {}) {
  const seen = new Set();
  let primed = false;
  let title = document.title;

  const enabled = () => supported && Notification.permission === 'granted' && localStorage.getItem(KEY) !== 'off';

  function show(heading, body, tag) {
    if (!enabled() || (document.hasFocus() && !document.hidden)) return;
    try {
      const note = new Notification(heading, { body, tag, icon: '/favicon.ico' });
      note.onclick = () => { window.focus(); onClick(tag); note.close(); };
    } catch { /* some browsers only allow notifications from a service worker */ }
  }

  function setTitle(count) {
    document.title = count ? `(${count}) ${title}` : title;
  }

  return {
    supported,
    get state() { return !supported ? 'unsupported' : Notification.permission === 'denied' ? 'blocked' : enabled() ? 'on' : 'off'; },
    async toggle() {
      if (!supported) return 'unsupported';
      if (enabled()) { localStorage.setItem(KEY, 'off'); return 'off'; }
      const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (permission === 'granted') { localStorage.setItem(KEY, 'on'); return 'on'; }
      return permission === 'denied' ? 'blocked' : 'off';
    },
    // Called with every state update. The first call only records what is already pending.
    update(state, cabinName) {
      const items = [
        ...state.questions.map((item) => ({ id: item.id, cabinId: item.cabinId, tag: item.agentId, title: `${item.role} has a question`, body: item.question })),
        ...state.approvals.map((item) => ({ id: item.id, cabinId: item.cabinId, tag: item.agentId, title: `${item.role} needs approval`, body: item.title })),
      ];
      for (const item of items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        if (primed) show(`${item.title} · ${cabinName(item)}`, String(item.body || '').slice(0, 180), item.tag);
      }
      setTitle(items.length);
      primed = true;
    },
    finished(cabin, status) {
      const text = status === 'review' ? 'Changes are ready for your review.' : status === 'completed' ? 'The task is finished.' : status === 'failed' ? 'The task failed.' : null;
      if (text) show(`${cabin.name}: ${text}`, (cabin.summary || cabin.error || cabin.request || '').slice(0, 160), `${cabin.id}-${status}`);
    },
    external(session) {
      show(`${session.title.slice(0, 60)} is waiting for you`, 'A Copilot session in another app needs an answer or approval.', `ext-${session.id}`);
    },
  };
}
