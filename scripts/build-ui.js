import * as esbuild from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '..');
const srcUi = path.join(root, 'src', 'ui');
const outDir = path.join(root, 'public');

await fs.mkdir(outDir, { recursive: true });
await fs.copyFile(path.join(srcUi, 'index.html'), path.join(outDir, 'index.html'));
await fs.copyFile(path.join(srcUi, 'styles.css'), path.join(outDir, 'styles.css'));

await esbuild.build({
  entryPoints: [path.join(srcUi, 'App.jsx')],
  bundle: true,
  minify: true,
  sourcemap: false,
  format: 'esm',
  jsx: 'automatic',
  outfile: path.join(outDir, 'app.js')
});

console.log('[build-ui] Built React dashboard into public/');
