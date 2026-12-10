import { createRequire } from 'node:module';
import { cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const metadata = require.resolve('vditor/package.json');
const source = dirname(metadata);
const { version } = require(metadata);
const project = fileURLToPath(new URL('../', import.meta.url));
const target = join(project, 'public/static', `vditor-${version}`);

// Vditor assembles URLs under dist/ for startup, preview, and toolbar actions.
// Stage outside public and publish atomically so Vite cannot copy a partial tree.
if (!existsSync(target)) {
  const staging = mkdtempSync(join(project, '.vditor-assets-'));
  try {
    mkdirSync(join(staging, 'dist'));
    for (const asset of [
      'LICENSE',
      'dist/css',
      'dist/images',
      'dist/js',
      'dist/index.css',
      'dist/method.min.js',
    ]) {
      cpSync(join(source, asset), join(staging, asset), { recursive: true });
    }
    mkdirSync(dirname(target), { recursive: true });
    try {
      renameSync(staging, target);
    } catch (error) {
      // Another dev/build process may have finished staging the same version.
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code) || !existsSync(target)) {
        throw error;
      }
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
