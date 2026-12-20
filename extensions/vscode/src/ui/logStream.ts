import * as vscode from 'vscode';
import { ACTIVE_STATUSES } from '../core/types.ts';
import { formatLogLine } from '../core/log.ts';
import type { MissionLog } from '../core/types.ts';
import type { OfficeStore } from '../core/store.ts';

const POLL_MS = 1200;
/** Everything a task does, live, in an output channel: agents created, tools used, messages, approvals, results. */
export class TaskLogs implements vscode.Disposable {
  private readonly store: OfficeStore;
  private readonly channels = new Map<string, { channel: vscode.OutputChannel; stop: () => void }>();

  constructor(store: OfficeStore) { this.store = store; }

  dispose(): void {
    for (const { channel, stop } of this.channels.values()) { stop(); channel.dispose(); }
    this.channels.clear();
  }

  show(missionId: string, title: string): void {
    const existing = this.channels.get(missionId);
    if (existing) { existing.channel.show(true); return; }
    const channel = vscode.window.createOutputChannel(`AgenVerse: ${title}`);
    let stopped = false;
    let lastN = 0;
    let quiet = 0;
    const stop = () => { stopped = true; };
    this.channels.set(missionId, { channel, stop });
    channel.show(true);
    const poll = async (): Promise<void> => {
      while (!stopped) {
        let log: MissionLog | undefined;
        try { log = await this.store.client.missionLog(missionId); } catch (error) {
          channel.appendLine(`(${(error as Error).message})`);
          if (!this.store.connected) await new Promise((resolve) => setTimeout(resolve, 3000));
        }
        if (log) {
          const fresh = log.log.filter((entry) => entry.n > lastN);
          if (lastN === 0) channel.appendLine(`${log.cabinName}: ${log.request}\n`);
          for (const entry of fresh) channel.appendLine(formatLogLine(entry));
          if (fresh.length) { lastN = fresh[fresh.length - 1]?.n ?? lastN; quiet = 0; } else quiet += 1;
          if (!ACTIVE_STATUSES.has(log.status) && quiet >= 2) { channel.appendLine(`\n— ${log.status} —`); return; }
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    };
    void poll();
  }
}
