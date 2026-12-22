import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as vscode from 'vscode';
import { AgenVerseClient } from './core/client.ts';
import { discoverConnection } from './core/connection.ts';
import { OfficeStore } from './core/store.ts';
import type { OfficeState } from './core/types.ts';
import { readSettings, SECTION } from './config.ts';
import { openWebsite, welcomeIfFirstRun } from './ui/welcome.ts';
import { AppsTree } from './ui/appsTree.ts';
import { CabinsTree } from './ui/cabinsTree.ts';
import { ChangeReview, CHANGE_SCHEME } from './ui/changeReview.ts';
import { ChangesTree } from './ui/changesTree.ts';
import { registerChat } from './ui/chat.ts';
import { registerCommands } from './ui/commands.ts';
import { Flows } from './ui/flows.ts';
import { InboxTree } from './ui/inboxTree.ts';
import { TaskLogs } from './ui/logStream.ts';
import { Notifier } from './ui/notifier.ts';
import { OfficePanel } from './ui/officePanel.ts';
import { StatusBar } from './ui/statusBar.ts';
import { registerTools } from './ui/tools.ts';
import { registerUriHandler } from './ui/uriHandler.ts';

let store: OfficeStore | undefined;

function isProcessAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); }, { once: true });
});

const asDisposable = (unsubscribe: () => void): vscode.Disposable => ({ dispose: unsubscribe });

/** A small read-only view of the extension, for tests and diagnostics. */
export interface AgenVerseApi {
  state(): OfficeState;
  officeReady(): boolean;
}

export function activate(context: vscode.ExtensionContext): AgenVerseApi {
  const officeStore = new OfficeStore({
    discover: async () => {
      const settings = readSettings();
      return discoverConnection(
        { dataDirectory: settings.dataDirectory, serverUrl: settings.serverUrl, token: await context.secrets.get('agenverse.token') },
        { env: process.env, homedir: homedir(), readFile: (path) => readFile(path, 'utf8'), isProcessAlive },
      );
    },
    createClient: (connection) => new AgenVerseClient(connection),
    sleep,
  });
  store = officeStore;

  const review = new ChangeReview(officeStore);
  const office = new OfficePanel(context.extensionUri, officeStore);
  const logs = new TaskLogs(officeStore);
  const flows = new Flows(officeStore, office, logs);

  const cabins = new CabinsTree(officeStore);
  const inbox = new InboxTree(officeStore);
  const changes = new ChangesTree(review);
  const apps = new AppsTree(officeStore);
  const cabinsView = vscode.window.createTreeView('agenverse.cabins', { treeDataProvider: cabins, showCollapseAll: true });
  inbox.view = vscode.window.createTreeView('agenverse.inbox', { treeDataProvider: inbox });
  changes.view = vscode.window.createTreeView('agenverse.changes', { treeDataProvider: changes, canSelectMany: true });
  const appsView = vscode.window.createTreeView('agenverse.apps', { treeDataProvider: apps });

  // Tell the views and their welcome text whether the editor is connected, and if not, why.
  const describe = () => {
    const { connection, snapshot } = officeStore.state;
    void vscode.commands.executeCommand('setContext', 'agenverse.connected', connection.phase === 'connected');
    void vscode.commands.executeCommand('setContext', 'agenverse.hasCabins', Boolean(snapshot?.cabins.length));
    const message = connection.phase === 'connected' ? undefined : [connection.message, connection.hint].filter(Boolean).join(' ');
    cabinsView.message = message;
    appsView.message = message;
  };
  describe();

  context.subscriptions.push(
    asDisposable(officeStore.onDidChange.on(describe)),
    review, office, logs, cabins, inbox, changes, apps, cabinsView, inbox.view, changes.view, appsView,
    new StatusBar(officeStore),
    new Notifier(officeStore),
    vscode.workspace.registerTextDocumentContentProvider(CHANGE_SCHEME, review),
    ...registerCommands({ store: officeStore, office, review, flows, logs, secrets: context.secrets }),
    registerChat(context, officeStore),
    ...registerTools(officeStore),
    registerUriHandler({ office, flows }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(`${SECTION}.dataDirectory`) || event.affectsConfiguration(`${SECTION}.serverUrl`)) void officeStore.reconnect();
    }),
  );

  officeStore.start();
  void welcomeIfFirstRun(context, officeStore);
  return { state: () => officeStore.state, officeReady: () => office.isReady };
}

export async function deactivate(): Promise<void> {
  await store?.stop();
}
