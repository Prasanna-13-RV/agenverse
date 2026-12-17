import webpush from 'web-push';
import { readJsonFile, writeJsonFile } from './json-store.mjs';

// Web Push to installed phone apps: alerts arrive even when the app is closed. The laptop sends them directly to
// each phone's push service (end-to-end encrypted payload), so no server is needed. Phones register their
// subscription in Firestore (agenverseRemote/{office}/pushSubscriptions/{uid}); the relay feeds them in here.
const KEYS_FILE = 'push-vapid.json';
const FINISHED = new Set(['completed', 'review', 'failed', 'interrupted']);
const ENDPOINT = /^https:\/\/[^\s]+$/;

export function outcomeLine(summary) {
  const lines = String(summary || '').replace(/\r/g, '').split('\n').map((line) => line.trim());
  const start = lines.findIndex((line) => /^#{1,4}\s*(outcome|summary|result)/i.test(line));
  const pick = (start >= 0 ? lines.slice(start + 1) : lines).find((line) => line && !line.startsWith('#'));
  return (pick || '').replace(/^[-*•]\s+/, '').replace(/\*\*|`/g, '').slice(0, 160);
}

// What changed since the last snapshot: new approvals, new questions and newly finished tasks.
export function pushEvents(previous, snapshot) {
  const events = [];
  const name = (item) => snapshot.cabins.find((cabin) => cabin.id === item.cabinId)?.name || item.cabinName || 'A cabin';
  for (const item of snapshot.approvals || []) if (!previous.ids.has(item.id)) events.push({ tag: item.id, title: `${name(item)} needs your approval`, body: `${item.role}: ${item.title}`.slice(0, 160) });
  for (const item of snapshot.questions || []) if (!previous.ids.has(item.id)) events.push({ tag: item.id, title: `${name(item)} has a question`, body: `${item.role}: ${item.question}`.slice(0, 160) });
  const tasks = [...snapshot.cabins.map((cabin) => ({ key: cabin.id, name: cabin.name, ...cabin })), ...(snapshot.sessionTasks || []).map((task) => ({ ...task, key: task.cabinId }))];
  for (const task of tasks) {
    const before = previous.status.get(task.key);
    if (!task.missionId || !FINISHED.has(task.status) || (before && before.missionId === task.missionId && FINISHED.has(before.status))) continue;
    if (!before) continue; // only transitions seen while running
    const verb = task.status === 'review' ? 'finished: changes to review' : task.status === 'failed' ? 'failed' : task.status === 'interrupted' ? 'was interrupted' : 'finished';
    events.push({ tag: `${task.missionId}-done`, title: `${task.name} ${verb}`, body: (task.status === 'failed' ? task.error : outcomeLine(task.summary)) || task.request || '' });
  }
  return events;
}

const memory = (snapshot) => ({
  ids: new Set([...(snapshot.approvals || []), ...(snapshot.questions || [])].map((item) => item.id)),
  status: new Map([...snapshot.cabins.map((cabin) => [cabin.id, { missionId: cabin.missionId, status: cabin.status }]),
    ...(snapshot.sessionTasks || []).map((task) => [task.cabinId, { missionId: task.missionId, status: task.status }])]),
});

export class PushNotifier {
  static async create({ engine, subject, send = webpush.sendNotification.bind(webpush) }) {
    let keys = await readJsonFile(KEYS_FILE, null);
    if (!keys?.publicKey || !keys?.privateKey) {
      keys = webpush.generateVAPIDKeys();
      await writeJsonFile(KEYS_FILE, keys);
    }
    return new PushNotifier({ engine, keys, subject, send });
  }

  constructor({ engine, keys, subject, send }) {
    this.engine = engine;
    this.keys = keys;
    this.publicKey = keys.publicKey;
    this.subject = /^(mailto:|https:\/\/)/.test(subject || '') ? subject : 'mailto:agenverse@localhost';
    this.send = send;
    this.subscriptions = new Map();
    this.collection = null;
    this.last = null;
    this.unsubscribe = engine.onChange(() => this.check());
  }

  // Called by the relay with the Firestore subscription collection while it is connected.
  attach(collection) {
    this.detach();
    this.collection = collection;
    this.stopListening = collection.onSnapshot((snapshot) => {
      this.subscriptions = new Map();
      for (const entry of snapshot.docs) {
        const data = entry.data();
        if (typeof data?.endpoint === 'string' && ENDPOINT.test(data.endpoint) && typeof data.p256dh === 'string' && typeof data.auth === 'string') {
          this.subscriptions.set(entry.id, { endpoint: data.endpoint, keys: { p256dh: data.p256dh, auth: data.auth } });
        }
      }
    }, (error) => console.error('Phone push subscriptions could not be read:', error.message));
  }

  detach() {
    this.stopListening?.();
    this.stopListening = null;
    this.collection = null;
    this.subscriptions = new Map();
  }

  check() {
    const snapshot = this.engine.snapshot();
    const previous = this.last;
    this.last = memory(snapshot);
    if (!previous || !this.subscriptions.size) return [];
    const events = pushEvents(previous, snapshot).slice(0, 5);
    for (const event of events) void this.broadcast(event);
    return events;
  }

  async broadcast(event) {
    const payload = JSON.stringify({ title: event.title.slice(0, 120), body: String(event.body || '').slice(0, 200), tag: event.tag });
    await Promise.all([...this.subscriptions].map(async ([uid, subscription]) => {
      try {
        await this.send(subscription, payload, { TTL: 3600, urgency: 'high', vapidDetails: { subject: this.subject, publicKey: this.keys.publicKey, privateKey: this.keys.privateKey } });
      } catch (error) {
        if (error?.statusCode === 404 || error?.statusCode === 410) {
          this.subscriptions.delete(uid);
          await this.collection?.doc(uid).delete().catch(() => {});
        } else console.error('Phone push failed:', error?.statusCode || '', error?.message || error);
      }
    }));
  }

  stop() {
    this.detach();
    this.unsubscribe?.();
  }
}
