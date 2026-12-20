import * as vscode from 'vscode';
import { ApiError } from '../core/client.ts';
import type { OfficeStore } from '../core/store.ts';
import { taskViews } from '../core/tasks.ts';
import type { ChangeDecision, ChangedFile, ChangeFileView, TaskView } from '../core/types.ts';
import { plural } from '../core/format.ts';

export const CHANGE_SCHEME = 'agenverse-change';

export interface ChangeGroup { task: TaskView; files: ChangedFile[] }
export interface ChangeRef { missionId: string; path: string }

type Side = 'original' | 'staged';

export function changeUri(missionId: string, path: string, side: Side, revision: number): vscode.Uri {
  return vscode.Uri.from({ scheme: CHANGE_SCHEME, path: `/${path}`, query: new URLSearchParams({ mission: missionId, side, rev: String(revision) }).toString() });
}

export function parseChangeUri(uri: vscode.Uri): { missionId: string; path: string; side: Side } {
  const query = new URLSearchParams(uri.query);
  return { missionId: query.get('mission') ?? '', path: uri.path.replace(/^\//, ''), side: query.get('side') === 'original' ? 'original' : 'staged' };
}

const groupBy = <T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const item of items) out.set(key(item), [...(out.get(key(item)) ?? []), item]);
  return out;
};

/**
 * Review of the agents' staged changes inside the editor: the list of changed files, native side-by-side diffs
 * (the editor's own diff view, with syntax colours), and per-file Accept and Reject like Copilot's edit review.
 * Accept writes the file into the real project folder; Reject drops it. Nothing reaches your folder before that.
 */
export class ChangeReview implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly contentChanged = new vscode.EventEmitter<vscode.Uri>();
  private readonly groupsChanged = new vscode.EventEmitter<void>();
  readonly onDidChange = this.contentChanged.event;
  readonly onDidChangeGroups = this.groupsChanged.event;

  private readonly store: OfficeStore;
  private readonly lists = new Map<string, Promise<ChangedFile[]>>();
  private readonly views = new Map<string, Promise<ChangeFileView>>();
  private readonly provided = new Set<string>();
  private readonly working = new Set<string>();
  private revision = 0;
  private readonly subscription: () => void;
  private readonly closing: vscode.Disposable;

  constructor(store: OfficeStore) {
    this.store = store;
    this.subscription = store.onDidChange.on(() => this.groupsChanged.fire());
    this.closing = vscode.workspace.onDidCloseTextDocument((document) => { this.provided.delete(document.uri.toString()); });
  }

  dispose(): void {
    this.subscription();
    this.closing.dispose();
    this.contentChanged.dispose();
    this.groupsChanged.dispose();
  }

  private listKey(task: TaskView): string { return `${task.missionId}:${task.changes}:${task.report?.endedAt ?? ''}`; }

  /** Tasks that have files waiting for review, with those files. */
  async groups(): Promise<ChangeGroup[]> {
    const tasks = taskViews(this.store.state.snapshot).filter((task) => task.changes > 0 && task.missionId);
    const groups = await Promise.all(tasks.map(async (task): Promise<ChangeGroup> => {
      const key = this.listKey(task);
      let pending = this.lists.get(key);
      if (!pending) {
        pending = this.store.client.changes(task.missionId as string);
        this.lists.set(key, pending);
        pending.catch(() => this.lists.delete(key));
      }
      try { return { task, files: await pending }; } catch { return { task, files: [] }; }
    }));
    return groups;
  }

  private view(missionId: string, path: string): Promise<ChangeFileView> {
    const key = `${missionId}|${path}`;
    let pending = this.views.get(key);
    if (!pending) {
      pending = this.store.client.changeFile(missionId, path);
      this.views.set(key, pending);
      pending.catch(() => this.views.delete(key));
    }
    return pending;
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    this.provided.add(uri.toString());
    const { missionId, path, side } = parseChangeUri(uri);
    let view: ChangeFileView;
    try { view = await this.view(missionId, path); } catch (error) {
      // The file was accepted or rejected while this diff was still open.
      return error instanceof ApiError && error.status === 404 ? '(This change has been applied or rejected.)' : `(Could not load this file: ${(error as Error).message})`;
    }
    if (view.binary) return '(Binary file. Open the AgenVerse app to review it.)';
    if (view.tooLarge) return '(This file is too large to show here. Open the AgenVerse app to review it.)';
    return (side === 'original' ? view.original : view.staged) ?? '';
  }

  /** Forget what was loaded for a task, so lists and open diffs read the latest state. */
  invalidate(missionId: string): void {
    for (const key of [...this.lists.keys()]) if (key.startsWith(`${missionId}:`)) this.lists.delete(key);
    for (const key of [...this.views.keys()]) if (key.startsWith(`${missionId}|`)) this.views.delete(key);
    this.revision += 1;
    for (const uri of this.provided) this.contentChanged.fire(vscode.Uri.parse(uri));
    this.groupsChanged.fire();
  }

  async openDiff(ref: ChangeRef): Promise<void> {
    try {
      const view = await this.view(ref.missionId, ref.path);
      const label = view.status === 'added' ? 'new file' : view.status === 'deleted' ? 'deleted' : 'proposed changes';
      await vscode.commands.executeCommand('vscode.diff',
        changeUri(ref.missionId, ref.path, 'original', this.revision), changeUri(ref.missionId, ref.path, 'staged', this.revision),
        `${ref.path} (AgenVerse: ${label})`, { preview: true });
    } catch (error) {
      void vscode.window.showErrorMessage(`Could not open the changes for ${ref.path}: ${(error as Error).message}`);
    }
  }

  private closeDiffs(missionId: string, paths?: readonly string[]): void {
    const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) => {
      if (!(tab.input instanceof vscode.TabInputTextDiff) || tab.input.modified.scheme !== CHANGE_SCHEME) return false;
      const parsed = parseChangeUri(tab.input.modified);
      return parsed.missionId === missionId && (!paths || paths.includes(parsed.path));
    });
    if (tabs.length) void vscode.window.tabGroups.close(tabs);
  }

  private async decide(missionId: string, request: { decision: 'approve' | 'reject'; paths?: string[]; keepRest?: boolean }, label: string): Promise<ChangeDecision | null> {
    if (this.working.has(missionId)) { void vscode.window.showInformationMessage('AgenVerse is still applying your last choice. Try again in a moment.'); return null; }
    this.working.add(missionId);
    try {
      const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: label }, () => this.store.client.decideChanges(missionId, request));
      this.closeDiffs(missionId, request.paths);
      this.invalidate(missionId);
      return result;
    } catch (error) {
      void vscode.window.showErrorMessage(`${label} failed: ${(error as Error).message}`);
      return null;
    } finally {
      this.working.delete(missionId);
    }
  }

  private reportHeld(result: ChangeDecision, missionId: string): void {
    const held = [...(result.conflicts ?? []), ...(result.skipped ?? [])];
    if (!held.length) return;
    const names = held.slice(0, 3).map((entry) => entry.path).join(', ');
    void vscode.window.showWarningMessage(`${plural(held.length, 'file')} could not be applied (${names}${held.length > 3 ? ', …' : ''}). ${held[0]?.reason ?? ''} They stay under review.`, 'Review')
      .then((choice) => { if (choice) void vscode.commands.executeCommand('agenverse.changes.focus', missionId); });
  }

  /** Writes the chosen files into the real project folder. The rest stay under review. */
  async accept(refs: readonly ChangeRef[]): Promise<void> {
    for (const [missionId, group] of groupBy(refs, (ref) => ref.missionId)) {
      const paths = group.map((ref) => ref.path);
      const result = await this.decide(missionId, { decision: 'approve', paths, keepRest: true }, paths.length === 1 ? `Applying ${paths[0]}` : `Applying ${plural(paths.length, 'file')}`);
      if (!result) continue;
      if (result.applied?.length) vscode.window.setStatusBarMessage(`$(check) AgenVerse applied ${plural(result.applied.length, 'file')}${result.remaining ? `, ${result.remaining} left to review` : ''}`, 5000);
      this.reportHeld(result, missionId);
    }
  }

  /** Drops the chosen files. They never reach the project folder. */
  async reject(refs: readonly ChangeRef[]): Promise<void> {
    for (const [missionId, group] of groupBy(refs, (ref) => ref.missionId)) {
      const paths = group.map((ref) => ref.path);
      const result = await this.decide(missionId, { decision: 'reject', paths }, paths.length === 1 ? `Rejecting ${paths[0]}` : `Rejecting ${plural(paths.length, 'file')}`);
      if (result) vscode.window.setStatusBarMessage(`$(discard) AgenVerse rejected ${plural(result.reverted?.length ?? paths.length, 'file')}${result.remaining ? `, ${result.remaining} left to review` : ''}`, 5000);
    }
  }

  async acceptAll(missionId: string): Promise<void> {
    const result = await this.decide(missionId, { decision: 'approve' }, 'Applying all changes');
    if (!result) return;
    vscode.window.setStatusBarMessage(`$(check) AgenVerse applied ${plural(result.applied?.length ?? 0, 'file')}`, 5000);
    this.reportHeld(result, missionId);
  }

  async rejectAll(missionId: string, count: number): Promise<void> {
    const choice = await vscode.window.showWarningMessage(`Discard all ${plural(count, 'proposed change')}? Your project folder is not modified.`, { modal: true }, 'Discard');
    if (choice !== 'Discard') return;
    const result = await this.decide(missionId, { decision: 'reject' }, 'Discarding changes');
    if (result) vscode.window.setStatusBarMessage('$(discard) AgenVerse discarded the proposed changes', 5000);
  }
}
