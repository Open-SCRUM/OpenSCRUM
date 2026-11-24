// Runs on a real PostgreSQL server (testing-postgres.ts): a job takes its
// advisory lock on a database connection of its own, and these tests hold that
// lock from another. PGlite has only the one connection.
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { db, sql } from './testing-postgres.ts';

// Test files reach the server only through the testing module, which switches to
// the test database first. Importing these statically would read the
// configuration before that.
const { createJobs, KEPT_RUNS, lockName } = await import('./jobs.ts');
const { errorEvents, jobRuns } = await import('./db/schema.ts');
const { errorCleanupJob, KEPT_DAYS } = await import('./errors.ts');

describe('jobs', () => {
  test('runNow runs a job, and fails for one that does not exist', async () => {
    const jobs = createJobs();
    let runs = 0;
    jobs.register({ name: 'count', everyMs: 1000, run: async () => void runs++ });

    assert.equal(await jobs.runNow('count'), 'ran');
    assert.equal(runs, 1);
    await assert.rejects(jobs.runNow('missing'), /no job called missing/);
  });

  test('a name can only be registered once', () => {
    const jobs = createJobs();
    jobs.register({ name: 'once', everyMs: 1000, run: async () => {} });
    assert.throws(() => jobs.register({ name: 'once', everyMs: 1000, run: async () => {} }));
  });

  test('a job runs once when two servers try at the same time', async () => {
    // Two servers sharing the database each have their own jobs.
    const first = createJobs();
    const second = createJobs();
    let running = 0;
    let runs = 0;
    const job = {
      name: 'shared',
      everyMs: 1000,
      run: async () => {
        runs++;
        running++;
        assert.equal(running, 1, 'two runs overlapped');
        await new Promise((resolve) => setTimeout(resolve, 100));
        running--;
      },
    };
    first.register(job);
    second.register(job);

    const results = await Promise.all([first.runNow('shared'), second.runNow('shared')]);

    assert.deepEqual(results.toSorted(), ['ran', 'skipped']);
    assert.equal(runs, 1);
  });

  test('a job skips its run while another lock holder has it, and runs again after', async () => {
    const jobs = createJobs();
    let runs = 0;
    jobs.register({ name: 'held', everyMs: 1000, run: async () => void runs++ });

    // The other holder is a separate connection to the same database.
    const holder = await db.$client.reserve();
    try {
      await holder`select pg_advisory_lock(hashtext(${lockName('held')}))`;
      assert.equal(await jobs.runNow('held'), 'skipped');
      assert.equal(runs, 0);
    } finally {
      await holder`select pg_advisory_unlock_all()`;
      holder.release();
    }

    assert.equal(await jobs.runNow('held'), 'ran');
    assert.equal(runs, 1);
  });

  test('a job that fails gives its lock back', async () => {
    const jobs = createJobs();
    let fail = true;
    jobs.register({
      name: 'flaky',
      everyMs: 1000,
      run: async () => {
        if (fail) throw new Error('Broken');
      },
    });

    await assert.rejects(jobs.runNow('flaky'), /Broken/);
    fail = false;
    assert.equal(await jobs.runNow('flaky'), 'ran');
  });

  test('knows when the next run is only while started', () => {
    const jobs = createJobs();
    jobs.register({ name: 'later', everyMs: 1000, run: async () => {} });
    assert.equal(jobs.nextRunAt('later'), undefined);

    jobs.start();
    assert.ok(jobs.nextRunAt('later')!.getTime() > Date.now());

    jobs.stop();
    assert.equal(jobs.nextRunAt('later'), undefined);
  });
});

describe('job history', () => {
  beforeEach(async () => {
    await db.execute(sql`delete from job_runs`);
  });

  const runsOf = (job: string) =>
    db.select().from(jobRuns).where(sql`${jobRuns.job} = ${job}`).orderBy(jobRuns.startedAt);

  test('records a run that went well', async () => {
    const jobs = createJobs();
    jobs.register({ name: 'tidy', everyMs: 1000, run: async () => {} });
    const before = Date.now();

    await jobs.runNow('tidy');

    const [run, ...others] = await runsOf('tidy');
    assert.equal(others.length, 0);
    assert.equal(run!.ok, true);
    assert.equal(run!.error, null);
    assert.ok(run!.startedAt.getTime() >= before - 1000);
    assert.ok(run!.finishedAt >= run!.startedAt);
  });

  test('records a run that failed, with a short message, and still fails', async () => {
    const jobs = createJobs();
    jobs.register({
      name: 'broken',
      everyMs: 1000,
      run: async () => {
        throw new Error(`Broken: ${'x'.repeat(1000)}`);
      },
    });

    await assert.rejects(jobs.runNow('broken'), /Broken/);

    const [run] = await runsOf('broken');
    assert.equal(run!.ok, false);
    assert.match(run!.error!, /^Broken: x+$/);
    assert.ok(run!.error!.length <= 300);
  });

  test('records nothing for a run that was skipped', async () => {
    const jobs = createJobs();
    jobs.register({ name: 'busy', everyMs: 1000, run: async () => {} });
    const holder = await db.$client.reserve();
    try {
      await holder`select pg_advisory_lock(hashtext(${lockName('busy')}))`;
      assert.equal(await jobs.runNow('busy'), 'skipped');
    } finally {
      await holder`select pg_advisory_unlock_all()`;
      holder.release();
    }

    assert.equal((await runsOf('busy')).length, 0);
  });

  test('keeps only the latest runs of each job', async () => {
    const jobs = createJobs();
    jobs.register({ name: 'often', everyMs: 1000, run: async () => {} });
    jobs.register({ name: 'seldom', everyMs: 1000, run: async () => {} });
    await jobs.runNow('seldom');
    // Older runs than the real one, as many as would fill the history twice over.
    const old = (index: number) => {
      const at = new Date(Date.now() - (index + 1) * 60_000);
      return { job: 'often', startedAt: at, finishedAt: at, ok: true };
    };
    await db.insert(jobRuns).values(Array.from({ length: KEPT_RUNS + 50 }, (_, index) => old(index)));

    await jobs.runNow('often');

    const kept = await runsOf('often');
    assert.equal(kept.length, KEPT_RUNS);
    // The run that just happened is the newest of them, and the oldest went.
    assert.ok(Date.now() - kept.at(-1)!.startedAt.getTime() < 10_000);
    assert.ok(kept[0]!.startedAt.getTime() > Date.now() - (KEPT_RUNS + 1) * 60_000);
    assert.equal((await runsOf('seldom')).length, 1);
  });

  test('a run that cannot be recorded does not fail the job', async () => {
    const jobs = createJobs();
    jobs.register({
      name: 'unrecorded',
      everyMs: 1000,
      run: async () => {
        // Takes away what the history is kept in, as a broken database would.
        await db.execute(sql`alter table job_runs rename to job_runs_away`);
      },
    });
    try {
      assert.equal(await jobs.runNow('unrecorded'), 'ran');
    } finally {
      await db.execute(sql`alter table job_runs_away rename to job_runs`);
    }
  });
});

describe('the error clean-up job', () => {
  test('runs daily under its lock, and deletes the errors older than 30 days', async () => {
    await db.execute(sql`delete from error_events`);
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
    await db.insert(errorEvents).values([
      { occurredAt: daysAgo(KEPT_DAYS + 2), source: 'server', message: 'Old', release: 'dev' },
      { occurredAt: daysAgo(KEPT_DAYS - 1), source: 'browser', message: 'Recent', release: 'dev' },
    ]);
    const jobs = createJobs();
    jobs.register(errorCleanupJob);
    assert.equal(errorCleanupJob.everyMs, 86_400_000);

    // Another server holding the lock means this one leaves the errors alone.
    const holder = await db.$client.reserve();
    try {
      await holder`select pg_advisory_lock(hashtext(${lockName(errorCleanupJob.name)}))`;
      assert.equal(await jobs.runNow(errorCleanupJob.name), 'skipped');
      assert.equal((await db.select().from(errorEvents)).length, 2);
    } finally {
      await holder`select pg_advisory_unlock_all()`;
      holder.release();
    }

    assert.equal(await jobs.runNow(errorCleanupJob.name), 'ran');
    const kept = await db.select({ message: errorEvents.message }).from(errorEvents);
    assert.deepEqual(kept, [{ message: 'Recent' }]);
  });
});
