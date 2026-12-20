// Replaces src/api.js inside the editor. Everything except the network call is the real module (labels, formatting,
// image helpers). api() goes through the extension host instead of fetch().
import { host } from '../host.js';

export * from '@agenverse/real-api';

export async function api(path, { method = 'GET', body } = {}) {
  return host.rpc(method, path, body);
}
