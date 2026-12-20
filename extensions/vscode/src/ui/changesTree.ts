import * as vscode from 'vscode';
import { plural } from '../core/format.ts';
import type { ChangedFile, TaskView } from '../core/types.ts';
import { ChangeReview, changeUri } from './changeReview.ts';
import type { ChangeRef } from './changeReview.ts';
import { changeIcon } from './icons.ts';
import { debounce } from './util.ts';

export type ChangeNode = { kind: 'task'; task: TaskView; files: ChangedFile[] } | { kind: 'file'; task: TaskView; file: ChangedFile };

export const refOf = (node: ChangeNode & { kind: 'file' }): ChangeRef => ({ missionId: node.task.missionId as string, path: node.file.path });

/** The files the agents want to change, per task. Click for a native diff; Accept or Reject each file. */
export class ChangesTree implements vscode.TreeDataProvider<ChangeNode>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<ChangeNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly review: ChangeReview;
  private readonly subscription: vscode.Disposable;
  view: vscode.TreeView<ChangeNode> | undefined;

  constructor(review: ChangeReview) {
    this.review = review;
    this.subscription = review.onDidChangeGroups(debounce(() => this.changed.fire(undefined), 250));
  }

  dispose(): void { this.subscription.dispose(); this.changed.dispose(); }

  async getChildren(node?: ChangeNode): Promise<ChangeNode[]> {
    if (!node) {
      const groups = await this.review.groups();
      const total = groups.reduce((sum, group) => sum + group.task.changes, 0);
      if (this.view) {
        this.view.badge = total ? { value: total, tooltip: `${plural(total, 'file')} to review` } : undefined;
        this.view.message = total ? undefined : 'No changes are waiting for review.';
      }
      return groups.map((group): ChangeNode => ({ kind: 'task', task: group.task, files: group.files }));
    }
    return node.kind === 'task' ? node.files.map((file): ChangeNode => ({ kind: 'file', task: node.task, file })) : [];
  }

  getTreeItem(node: ChangeNode): vscode.TreeItem {
    if (node.kind === 'task') {
      const item = new vscode.TreeItem(node.task.name, vscode.TreeItemCollapsibleState.Expanded);
      item.id = `changes:${node.task.missionId}`;
      item.description = `${plural(node.task.changes, 'file')} to review`;
      item.iconPath = new vscode.ThemeIcon('git-pull-request', new vscode.ThemeColor('charts.purple'));
      item.contextValue = 'changeTask';
      item.tooltip = 'Accept writes a file into your project folder. Reject drops it. Nothing reaches the folder before you decide.';
      return item;
    }
    const name = node.file.path.split('/').pop() ?? node.file.path;
    const item = new vscode.TreeItem(name, vscode.TreeItemCollapsibleState.None);
    item.id = `change:${node.task.missionId}:${node.file.path}`;
    item.resourceUri = changeUri(node.task.missionId as string, node.file.path, 'staged', 0);
    item.description = `${node.file.path.includes('/') ? `${node.file.path.slice(0, node.file.path.lastIndexOf('/'))} · ` : ''}${node.file.status}`;
    item.iconPath = changeIcon(node.file.status);
    item.contextValue = 'changeFile';
    item.tooltip = `${node.file.path} (${node.file.status})${node.file.binary ? ' · binary' : ''}`;
    item.command = { command: 'agenverse.openDiff', title: 'Open the diff', arguments: [node] };
    return item;
  }
}
