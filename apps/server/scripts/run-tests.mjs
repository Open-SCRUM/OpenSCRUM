// Runs the server tests, several files at a time. Each file holds its own
// database in memory (see src/testing.ts), which takes several hundred
// megabytes, so the number at once is half the processors, but no more than
// there are gigabytes free. TEST_CONCURRENCY sets it instead. Anything after
// `pnpm test` (such as a test file) is passed on to node --test. Not named
// test.mjs, which node --test would take for a test file and run again.
import { spawnSync } from 'node:child_process';
import os from 'node:os';

const GIB = 1024 ** 3;
const chosen = process.env.TEST_CONCURRENCY;
if (chosen !== undefined && !/^[1-9]\d*$/.test(chosen)) {
  console.error(`TEST_CONCURRENCY must be a whole number above 0, not "${chosen}".`);
  process.exit(1);
}
const halfTheProcessors = Math.floor(os.availableParallelism() / 2);
const gigabytesFree = Math.floor(os.freemem() / GIB);
const concurrency = chosen ? Number(chosen) : Math.max(1, Math.min(halfTheProcessors, gigabytesFree));
const files = concurrency === 1 ? 'file' : 'files';
console.log(`Running the server tests ${concurrency} ${files} at a time.`);

const run = spawnSync(
  process.execPath,
  [
    '--env-file-if-exists=../../.env',
    '--test',
    `--test-concurrency=${concurrency}`,
    // A test that hangs fails after two minutes rather than stalling the run.
    '--test-timeout=120000',
    '--test-global-setup=src/testing-snapshot.ts',
    ...process.argv.slice(2),
  ],
  { stdio: 'inherit' },
);
process.exit(run.status ?? 1);
