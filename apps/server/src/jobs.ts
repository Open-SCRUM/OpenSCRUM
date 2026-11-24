import { and, desc, eq, notInArray } from 'drizzle-orm';
import { db } from './db/client.ts';
import { jobRuns } from './db/schema.ts';

/** A piece of work the server does again and again, such as deleting old meetings. */
export type Job = {
  /** Identifies the job, and the database lock that keeps it from running twice at once. */
  name: string;
  /** How long to wait between runs. */
  everyMs: number;
  run: () => Promise<void>;
};

/** How long after the server starts the first run happens, so a restart does not hold up starting. */
const FIRST_RUN_DELAY_MS = 60_000;

/** The name the database lock for a job is taken under. */
export const lockName = (job: string) => `openscrum-job:${job}`;

/** How many runs of each job are kept for the operator dashboard. */
export const KEPT_RUNS = 100;

/** The longest error message that is kept: enough to recognise the problem, not a stack trace. */
const MAX_ERROR_LENGTH = 300;

/**
 * Notes how a run went, and forgets the runs beyond the latest KEPT_RUNS of
 * that job. A problem with this must never be what fails a job, so it is only logged.
 */
async function recordRun(name: string, startedAt: Date, failure?: unknown) {
  try {
    const message = failure instanceof Error ? failure.message : String(failure);
    await db.insert(jobRuns).values({
      job: name,
      startedAt,
      finishedAt: new Date(),
      ok: failure === undefined,
      error: failure === undefined ? null : message.slice(0, MAX_ERROR_LENGTH),
    });
    const latest = db
      .select({ id: jobRuns.id })
      .from(jobRuns)
      .where(eq(jobRuns.job, name))
      .orderBy(desc(jobRuns.startedAt), desc(jobRuns.id))
      .limit(KEPT_RUNS);
    await db.delete(jobRuns).where(and(eq(jobRuns.job, name), notInArray(jobRuns.id, latest)));
  } catch (error) {
    console.error(`The ${name} job's run could not be recorded:`, error);
  }
}

/**
 * Runs jobs on a schedule. Each run takes a PostgreSQL advisory lock first,
 * so when several servers share one database only one of them runs a job at a
 * time, and the others skip that run.
 */
export function createJobs() {
  const jobs = new Map<string, { job: Job; timer?: NodeJS.Timeout; nextRunAt?: Date }>();
  let started = false;

  /**
   * Runs a job now, unless another server is running it. Resolves with whether
   * it ran. Used by the schedule, and by tests so they do not have to wait.
   */
  async function runNow(name: string): Promise<'ran' | 'skipped'> {
    const entry = jobs.get(name);
    if (!entry) throw new Error(`There is no job called ${name}`);

    // The lock belongs to one database connection, so take it and give it back
    // on the same one rather than on whichever the pool hands out.
    const connection = await db.$client.reserve();
    try {
      const [lock] = await connection`
        select pg_try_advisory_lock(hashtext(${lockName(name)})) as locked
      `;
      if (!lock?.locked) return 'skipped';
      const startedAt = new Date();
      try {
        await entry.job.run();
        await recordRun(name, startedAt);
        return 'ran';
      } catch (error) {
        await recordRun(name, startedAt, error);
        throw error;
      } finally {
        await connection`select pg_advisory_unlock(hashtext(${lockName(name)}))`;
      }
    } finally {
      connection.release();
    }
  }

  function schedule(name: string, delayMs: number) {
    const entry = jobs.get(name)!;
    entry.nextRunAt = new Date(Date.now() + delayMs);
    entry.timer = setTimeout(async () => {
      // A failing run must not stop the job from being tried again.
      await runNow(name).catch((error) => console.error(`The ${name} job failed:`, error));
      if (started) schedule(name, entry.job.everyMs);
    }, delayMs);
    // Waiting for the next run must not keep a stopping server alive.
    entry.timer.unref();
  }

  return {
    register(job: Job) {
      if (jobs.has(job.name)) throw new Error(`There is already a job called ${job.name}`);
      jobs.set(job.name, { job });
      if (started) schedule(job.name, FIRST_RUN_DELAY_MS);
    },
    /** Starts running every job on its schedule. */
    start() {
      started = true;
      for (const name of jobs.keys()) schedule(name, FIRST_RUN_DELAY_MS);
    },
    /** Stops scheduling. A run that is under way finishes. */
    stop() {
      started = false;
      for (const entry of jobs.values()) {
        clearTimeout(entry.timer);
        entry.timer = undefined;
        entry.nextRunAt = undefined;
      }
    },
    runNow,
    /** When this server will next run the job, or undefined while it is not started. */
    nextRunAt: (name: string) => jobs.get(name)?.nextRunAt,
  };
}

/** The jobs of this server. */
export const jobs = createJobs();
