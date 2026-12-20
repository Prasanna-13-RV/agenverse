import * as vscode from 'vscode';
import type { AgentState, ChangeStatus, MissionStatus } from '../core/types.ts';

const icon = (id: string, color?: string) => new vscode.ThemeIcon(id, color ? new vscode.ThemeColor(color) : undefined);

export function taskIcon(status: MissionStatus, needsYou: boolean): vscode.ThemeIcon {
  if (needsYou) return icon('bell-dot', 'charts.yellow');
  switch (status) {
    case 'starting': case 'running': return icon('sync~spin', 'charts.green');
    case 'review': return icon('diff', 'charts.purple');
    case 'completed': return icon('pass', 'testing.iconPassed');
    case 'failed': case 'interrupted': return icon('error', 'testing.iconFailed');
    case 'stopped': return icon('debug-stop', 'descriptionForeground');
    default: return icon('circle-large-outline', 'descriptionForeground');
  }
}

export function agentIcon(state: AgentState, isChief: boolean): vscode.ThemeIcon {
  switch (state) {
    case 'working': case 'starting': return icon(isChief ? 'account' : 'person', 'charts.green');
    case 'waiting': return icon('bell-dot', 'charts.yellow');
    case 'done': return icon('check', 'testing.iconPassed');
    case 'failed': return icon('error', 'testing.iconFailed');
    case 'stopped': return icon('debug-stop', 'descriptionForeground');
    default: return icon(isChief ? 'account' : 'person', 'descriptionForeground');
  }
}

export function riskIcon(risk: string): vscode.ThemeIcon {
  switch (risk) {
    case 'command': return icon('terminal', 'charts.red');
    case 'network': return icon('globe', 'charts.orange');
    case 'writes': return icon('edit', 'charts.yellow');
    case 'read': return icon('eye', 'charts.blue');
    default: return icon('shield', 'charts.yellow');
  }
}

export function changeIcon(status: ChangeStatus): vscode.ThemeIcon {
  switch (status) {
    case 'added': return icon('diff-added', 'gitDecoration.addedResourceForeground');
    case 'deleted': return icon('diff-removed', 'gitDecoration.deletedResourceForeground');
    default: return icon('diff-modified', 'gitDecoration.modifiedResourceForeground');
  }
}

export function appIcon(client: string): vscode.ThemeIcon {
  if (/intellij|jetbrains|android/i.test(client)) return icon('device-mobile');
  if (/vscode/i.test(client)) return icon('code');
  if (/cli/i.test(client)) return icon('terminal-cmd');
  return icon('window');
}
