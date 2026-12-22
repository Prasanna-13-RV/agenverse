import * as vscode from 'vscode';
import type { Flows } from './flows.ts';
import type { OfficePanel } from './officePanel.ts';

/**
 * Links that open AgenVerse in VS Code, for example from the website:
 *   vscode://agenverse.agenverse/office      opens the 3D office
 *   vscode://agenverse.agenverse/new-task    opens the task box
 *   vscode://agenverse.agenverse/review      opens the changes waiting for review
 * Only these three actions are accepted. Each one only shows a view or asks the user for input; nothing is started,
 * approved or changed by the link itself.
 */
export interface UriDeps {
  office: OfficePanel;
  flows: Flows;
}

export const LINK_ROUTES = ['/office', '/new-task', '/review'] as const;

export function registerUriHandler(deps: UriDeps): vscode.Disposable {
  return vscode.window.registerUriHandler({
    handleUri(uri: vscode.Uri) {
      const route = uri.path.replace(/\/+$/, '');
      if (route === '/office') deps.office.reveal();
      else if (route === '/new-task') { if (deps.flows.ensureConnected()) void vscode.commands.executeCommand('agenverse.quickTask'); }
      else if (route === '/review') void vscode.commands.executeCommand('agenverse.reviewChanges');
      else void vscode.window.showInformationMessage(`That AgenVerse link is not recognised. Known links: ${LINK_ROUTES.join(', ')}.`);
    },
  });
}
