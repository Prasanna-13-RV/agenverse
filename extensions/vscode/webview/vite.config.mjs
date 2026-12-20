import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Builds the office webview. It reuses the browser app's React components and 3D scene from ../../../src, with two
// modules swapped for editor versions: api.js (requests go through the extension host), dialogs.js (native dialogs) and
// the browser-only pieces (sign-out, sharing, camera), which are left out.
const posix = (url) => fileURLToPath(url).replaceAll('\\', '/');
const here = posix(new URL('.', import.meta.url)).replace(/\/$/, '');
const repo = posix(new URL('../../..', import.meta.url)).replace(/\/$/, '');
const swaps = new Map([
  [`${repo}/src/api.js`, `${here}/shims/api.js`],
  [`${repo}/src/dialogs.js`, `${here}/shims/dialogs.js`],
  [`${repo}/src/AdminLink.jsx`, `${here}/shims/web-only.jsx`],
  [`${repo}/src/ShareOffice.jsx`, `${here}/shims/web-only.jsx`],
  [`${repo}/src/CameraRelay.jsx`, `${here}/shims/web-only.jsx`],
]);

function editorModules() {
  return {
    name: 'agenverse-editor-modules',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || importer.replaceAll('\\', '/').startsWith(`${here}/shims/`)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved ? swaps.get(resolved.id.replaceAll('\\', '/')) ?? null : null;
    },
  };
}

export default defineConfig({
  root: here,
  plugins: [editorModules(), react()],
  resolve: { alias: { '@agenverse/real-api': `${repo}/src/api.js` }, dedupe: ['react', 'react-dom', 'three'] },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: `${here}/../media/webview`,
    emptyOutDir: true,
    cssCodeSplit: false,
    chunkSizeWarningLimit: 1200,
    modulePreload: false,
    rolldownOptions: {
      input: `${here}/main.jsx`,
      output: { format: 'iife', entryFileNames: 'webview.js', assetFileNames: 'webview[extname]', codeSplitting: false },
    },
  },
});
