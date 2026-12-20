import * as vscode from 'vscode';

export type NotificationLevel = 'all' | 'needsYou' | 'off';

export interface Settings {
  dataDirectory: string;
  serverUrl: string;
  notifications: NotificationLevel;
  defaultCabin: string;
  openOfficeOnTaskStart: boolean;
  streamTaskLog: boolean;
  websiteUrl: string;
}

export const SECTION = 'agenverse';

export function readSettings(): Settings {
  const config = vscode.workspace.getConfiguration(SECTION);
  const level = config.get<string>('notifications', 'all');
  return {
    dataDirectory: config.get<string>('dataDirectory', ''),
    serverUrl: config.get<string>('serverUrl', ''),
    notifications: level === 'needsYou' || level === 'off' ? level : 'all',
    defaultCabin: config.get<string>('defaultCabin', ''),
    openOfficeOnTaskStart: config.get<boolean>('openOfficeOnTaskStart', true),
    streamTaskLog: config.get<boolean>('streamTaskLog', false),
    websiteUrl: config.get<string>('websiteUrl', ''),
  };
}

export function workspaceFolders(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
}
