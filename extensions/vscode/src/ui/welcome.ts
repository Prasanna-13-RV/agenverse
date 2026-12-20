import * as vscode from 'vscode';
import type { OfficeStore } from '../core/store.ts';
import { readSettings } from '../config.ts';

const FIRST_RUN_KEY = 'agenverse.welcomeShown';

/** The AgenVerse website for this install: the setting when given, otherwise the server this editor is connected to. */
export function websiteFor(store: OfficeStore): string | undefined {
  const configured = readSettings().websiteUrl.trim();
  if (configured) return configured;
  return store.state.connection.url;
}

export async function openWebsite(store: OfficeStore): Promise<void> {
  const url = websiteFor(store);
  if (!url) {
    const choice = await vscode.window.showInformationMessage('Set the AgenVerse website address (agenverse.websiteUrl) or start AgenVerse on this computer.', 'Open Settings');
    if (choice) await vscode.commands.executeCommand('agenverse.openSettings');
    return;
  }
  await vscode.env.openExternal(vscode.Uri.parse(url));
}

/** The first time the extension is installed, point the user at the website: setup, updates and the full guide. */
export async function welcomeIfFirstRun(context: vscode.ExtensionContext, store: OfficeStore): Promise<void> {
  if (context.globalState.get<boolean>(FIRST_RUN_KEY)) return;
  await context.globalState.update(FIRST_RUN_KEY, true);
  const choice = await vscode.window.showInformationMessage(
    'AgenVerse is installed. Start AgenVerse on this computer, then watch and direct your agents from here. The website has the setup guide and updates.',
    'Open the AgenVerse website', 'Getting started',
  );
  if (choice === 'Open the AgenVerse website') await openWebsite(store);
  if (choice === 'Getting started') await vscode.commands.executeCommand('workbench.action.openWalkthrough', 'agenverse.agenverse#agenverse.start', false);
}
