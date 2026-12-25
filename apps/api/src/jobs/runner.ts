import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import type { Db } from "../db/client.js";
import { reportUnexpectedFailure } from "../observability/sentry.js";
import { JobTryFailed, type JobDefinition, type StepResult } from "./job.js";
import {
  activeCompanies,
  addDailyJob,
  claimJob,
  companiesWithWork,
  continueJob,
  finishJob,
  LEASE_SECONDS,
  postponeJob,
  renewLease,
  retryJob,
  stopJob,
  type ClaimedJob,
} from "./queue.js";

export interface RunnerDeps {
  db: Db;
  authDb: Db;
  log: Pick<FastifyBaseLogger, "info" | "warn" | "error">;
  /** For tests, which cannot wait minutes. */
  timing?: { stepLimitMs: number; renewEveryMs: number };
}

/** Without a limit, one call that never answers would stop its kind for every company. */
export const STEP_LIMIT_MS = 5 * 60_000;
const TIMING = { stepLimitMs: STEP_LIMIT_MS, renewEveryMs: (LEASE_SECONDS * 1000) / 3 };

const POLL_MS = 3000;
const DAILY_CHECK_MS = 60_000;

async function claimNext({ db, authDb }: RunnerDeps, kind: string): Promise<ClaimedJob | undefined> {
  for (const workspaceId of await companiesWithWork(authDb, kind)) {
    const job = await claimJob(db, workspaceId, kind);
    if (job !== undefined) return job;
  }
  return undefined;
}

type Outcome = StepResult | { state: "failed"; code: string };

function settle(db: Db, job: ClaimedJob, result: Outcome): Promise<boolean> {
  switch (result.state) {
    case "progress":
      return continueJob(db, job);
    case "finished":
      return finishJob(db, job);
    case "again":
      return postponeJob(db, job, result.at);
    case "stopped":
      return stopJob(db, job, result.code);
    case "failed":
      return retryJob(db, job, result.code);
  }
}

function rejectWhenAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

/**
 * Takes one due job of a kind and runs one step of it. Answers whether there
 * was one, so a caller can go on until the line is empty. Tests call this
 * directly instead of starting the runner.
 */
export async function runOneStep(deps: RunnerDeps, definition: JobDefinition): Promise<boolean> {
  const { db, log, timing = TIMING } = deps;
  const job = await claimNext(deps, definition.kind);
  if (job === undefined) return false;
  const about = { jobId: job.id, workspaceId: job.workspaceId, kind: job.kind, attempt: job.attempts };

  const giveUp = new AbortController();
  const limit = setTimeout(() => giveUp.abort(new JobTryFailed("JOB_STEP_TIMEOUT")), timing.stepLimitMs);
  // A slow step keeps its job. If this fails the lease ends and the result below is refused.
  const renewal = setInterval(() => {
    renewLease(db, job).then(
      (kept) => {
        if (!kept) giveUp.abort(new JobTryFailed("JOB_LEASE_LOST"));
      },
      (error: unknown) => log.warn({ ...about, err: error, event: "job.renew_failed" }),
    );
  }, timing.renewEveryMs);
  renewal.unref();

  let outcome: Outcome;
  try {
    outcome = await Promise.race([
      definition.step({
        db,
        jobId: job.id,
        workspaceId: job.workspaceId,
        subjectId: job.subjectId,
        onceKey: job.onceKey,
        attempt: job.attempts,
        signal: giveUp.signal,
      }),
      rejectWhenAborted(giveUp.signal),
    ]);
    if (outcome.state === "stopped") log.warn({ ...about, code: outcome.code, event: "job.stopped" });
  } catch (error) {
    const code = error instanceof JobTryFailed ? error.code : "JOB_STEP_FAILED";
    log.error({ ...about, err: error, code, event: "job.try_failed" });
    if (!(error instanceof JobTryFailed)) {
      reportUnexpectedFailure(error, {
        commandId: job.id,
        workspaceId: job.workspaceId,
        commandType: `job:${job.kind}`,
        origin: "BACKGROUND_JOB",
      });
    }
    outcome = { state: "failed", code };
  } finally {
    clearTimeout(limit);
    clearInterval(renewal);
  }
  // Outside the try: a result that cannot be saved is not a failed step. The lease ends and the job runs again.
  const kept = await settle(db, job, outcome);
  if (!kept) log.warn({ ...about, event: "job.lease_lost" });
  return true;
}

/** One company with a time zone nobody knows does not cost the others their day. */
export async function addDailyJobs({ db, authDb, log }: RunnerDeps, definition: JobDefinition): Promise<void> {
  for (const workspaceId of await activeCompanies(authDb)) {
    try {
      await addDailyJob(db, workspaceId, definition);
    } catch (error) {
      log.error({ err: error, workspaceId, kind: definition.kind, event: "job.daily_failed" });
    }
  }
}

/** One loop per kind, so a long import does not hold up an email. */
async function runKind(deps: RunnerDeps, definition: JobDefinition, stop: AbortSignal): Promise<void> {
  let dailyCheckAt = 0;
  while (!stop.aborted) {
    let worked = false;
    try {
      if (definition.daily === true && Date.now() >= dailyCheckAt) {
        dailyCheckAt = Date.now() + DAILY_CHECK_MS;
        await addDailyJobs(deps, definition);
      }
      worked = await runOneStep(deps, definition);
    } catch (error) {
      deps.log.error({ err: error, kind: definition.kind, event: "job.runner_failed" });
    }
    if (!worked) await pause(POLL_MS, stop);
  }
}

function pause(ms: number, stop: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (stop.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      stop.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    stop.addEventListener("abort", done);
  });
}

/**
 * Runs the jobs while the server is up. Only the two entry points call this:
 * buildServer does not, so no test has a runner working behind it.
 */
export function startJobsWithServer(
  app: FastifyInstance,
  { db, authDb }: Pick<RunnerDeps, "db" | "authDb">,
  definitions: readonly JobDefinition[],
): void {
  const stop = new AbortController();
  let loops: Promise<void>[] = [];
  app.addHook("onReady", async () => {
    loops = definitions.map((definition) => runKind({ db, authDb, log: app.log }, definition, stop.signal));
  });
  app.addHook("onClose", async () => {
    stop.abort();
    await Promise.all(loops);
  });
}
