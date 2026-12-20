// Replaces src/dialogs.js inside the editor: webviews cannot show window.confirm, so the host shows a native dialog.
import { host } from '../host.js';

export function confirmAction(message) {
  return host.confirm(String(message));
}
