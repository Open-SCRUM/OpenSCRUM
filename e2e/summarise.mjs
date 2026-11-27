// Prints the violations a run of the suite recorded, grouped by rule: which
// pages and projects each was on, and a few of the elements. For the audit.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const file = path.join(import.meta.dirname, 'results/violations.jsonl');
if (!existsSync(file)) {
  console.log('No violations were recorded in the last run, of any impact.');
  process.exit(0);
}
const rows = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
const byRule = new Map();
for (const row of rows) {
  const key = `${row.impact} ${row.id}`;
  const entry = byRule.get(key) ?? { help: row.help, states: new Set(), nodes: new Map() };
  entry.states.add(`${row.state} [${row.project}]`);
  for (const node of row.nodes) entry.nodes.set(node.target, node);
  byRule.set(key, entry);
}
for (const [key, entry] of [...byRule].sort()) {
  console.log(`\n${key}: ${entry.help}`);
  console.log(`  on: ${[...entry.states].join('; ')}`);
  for (const node of [...entry.nodes.values()].slice(0, Number(process.argv[2] ?? 6))) {
    console.log(`  - ${node.target}\n    ${node.html}\n    ${(node.summary ?? '').replace(/\n/g, ' | ')}`);
  }
}
