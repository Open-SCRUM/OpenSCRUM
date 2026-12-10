// Runs the server tests, several files at a time. Each file holds its own
// database in memory (see src/testing.ts), which takes several hundred
// megabytes, so the number at once is half the processors, but no more than
// there are gigabytes free. TEST_CONCURRENCY sets it instead. Anything after
// `pnpm test` (such as a test file) is passed on to node --test. Not named
// test.mjs, which node --test would take for a test file and run again.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';

const GIB = 1024 ** 3;
const chosen = process.env.TEST_CONCURRENCY;
if (chosen !== undefined && !/^[1-9]\d*$/.test(chosen)) {
  console.error(`TEST_CONCURRENCY must be a whole number above 0, not "${chosen}".`);
  process.exit(1);
}

/** Memory available without swapping; on Linux os.freemem() leaves out reclaimable cache. */
function availableMemoryBytes() {
  if (process.platform === 'linux') {
    try {
      const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(readFileSync('/proc/meminfo', 'utf8'));
      if (match) return Number(match[1]) * 1024;
    } catch {
      // Fall back to os.freemem() below.
    }
  }
  return os.freemem();
}

const halfTheProcessors = Math.floor(os.availableParallelism() / 2);
const gigabytesFree = Math.floor(availableMemoryBytes() / GIB);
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
