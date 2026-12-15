import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const assets = [
  ['src/nodes/OpenScrum/openscrum.svg', 'dist/nodes/OpenScrum/openscrum.svg'],
  ['src/nodes/OpenScrumTrigger/openscrum.svg', 'dist/nodes/OpenScrumTrigger/openscrum.svg'],
];

for (const [source, destination] of assets) {
  const target = resolve(root, destination);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(resolve(root, source), target);
}

// n8n loads compiled community nodes from dist/ via CommonJS require().
writeFileSync(resolve(root, 'dist/package.json'), '{"type":"commonjs"}\n');
