import * as vscode from 'vscode';
import { timeAgo, truncate } from '../core/format.ts';
import type { OfficeStore } from '../core/store.ts';
import { taskViews } from '../core/tasks.ts';
import type { ExternalSession } from '../core/types.ts';
import { appIcon } from './icons.ts';
import { debounce } from './util.ts';

const APP_NAME = (client: string): string => (/intellij|jetbrains|android/i.test(client) ? 'Android Studio' : /vscode/i.test(client) ? 'VS Code' : /cli/i.test(client) ? 'Copilot CLI' : 'Copilot app');
const folderOf = (session: ExternalSession): string => session.cwd.split(/[\\/]/).filter(Boolean).pop() ?? 'session';
const STATE: Record<ExternalSession['state'], string> = { idle: 'Idle', working: 'Working', waiting: 'Needs you in the app' };

/** Copilot sessions open in Android Studio, VS Code or the CLI. Idle ones can be given a prompt from here. */
export class AppsTree implements vscode.TreeDataProvider<ExternalSession>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly store: OfficeStore;
  private readonly subscription: () => void;

  constructor(store: OfficeStore) {
    this.store = store;
    this.subscription = store.onDidChange.on(debounce(() => this.changed.fire(undefined), 300));
  }

  dispose(): void { this.subscription(); this.changed.dispose(); }

  getChildren(): ExternalSession[] {
    const order = { waiting: 0, working: 1, idle: 2 } as const;
    return [...this.store.state.sessions].sort((a, b) => order[a.state] - order[b.state] || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  getTreeItem(session: ExternalSession): vscode.TreeItem {
    const followUp = taskViews(this.store.state.snapshot).find((task) => task.cabinId === `ext-${session.id}`);
    const item = new vscode.TreeItem(folderOf(session), vscode.TreeItemCollapsibleState.None);
    item.id = `session:${session.id}`;
    item.description = `${APP_NAME(session.client)} · ${followUp && followUp.status !== 'idle' ? `AgenVerse follow-up ${followUp.status}` : STATE[session.state]}`;
    item.iconPath = appIcon(session.client);
    item.contextValue = session.state === 'idle' && !(followUp && (followUp.changes > 0 || followUp.status === 'running' || followUp.status === 'starting')) ? 'session idle' : 'session busy';
    const text = new vscode.MarkdownString(undefined, true);
    text.appendMarkdown(`**${folderOf(session)}** · ${APP_NAME(session.client)}\n\n${truncate(session.title, 200)}\n\n\`${session.cwd}\`\n\n${STATE[session.state]}${session.updatedAt ? ` · active ${timeAgo(session.updatedAt)}` : ''}`);
    if (session.lastActivity) text.appendMarkdown(`\n\nLast: ${truncate(session.lastActivity, 120)}`);
    item.tooltip = text;
    return item;
  }
}
