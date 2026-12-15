import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
writeFileSync(resolve(root, 'dist/package.json'), '{"type":"commonjs"}\n');

// Zapier Platform CLI expects `require('./dist/index.js')` to directly return the App object.
const entryPath = resolve(root, 'dist/index.js');
const content = readFileSync(entryPath, 'utf8');
if (!content.includes('module.exports = Object.assign(exports.default')) {
  appendFileSync(
    entryPath,
    '\nmodule.exports = Object.assign(exports.default, exports);\n',
  );
}
