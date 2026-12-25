import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { backgroundJobs, workspaces } from "../db/schema.js";
import { inWorkspace, type TenantTx } from "../db/tenant.js";
import { currentBusinessDate } from "../reads/business-date.js";
import { workspaceTimezone } from "../reads/workspace-day.js";
import type { JobDefinition } from "./job.js";

/** The only file that writes background_jobs (ADR-0022, guard A16). */

export const LEASE_SECONDS = 60;
/** Waits between tries; one more failure after the last stops the job. */
export const RETRY_DELAYS_SECONDS = [10, 60, 300, 1800, 7200] as const;
const MAX_ATTEMPTS = RETRY_DELAYS_SECONDS.length + 1;
/** A process that dies during every try leaves no error of its own. */
export const INTERRUPTED = "JOB_INTERRUPTED";

export interface ClaimedJob {
  id: string;
  workspaceId: string;
  kind: string;
  subjectId: string;
  onceKey: string | null;
  attempts: number;
  leaseToken: string;
}

const unfinished = and(isNull(backgroundJobs.finishedAt), isNull(backgroundJobs.failedAt));
const due = sql`${unfinished} and ${backgroundJobs.runAfter} <= now()
  and (${backgroundJobs.leaseUntil} is null or ${backgroundJobs.leaseUntil} <= now())`;

/**
 * Adds a job inside the caller's transaction, so the job and its cause are
 * saved together or not at all. Returns undefined when `onceKey` or
 * `exclusiveKey` is already taken; a call racing another waits for it first.
 */
export async function addJob(
  tx: TenantTx,
  definition: JobDefinition,
  job: {
    workspaceId: string;
    subjectId: string;
    commandId?: string;
    onceKey?: string;
    exclusiveKey?: string;
    runAfter?: Date;
  },
): Promise<string | undefined> {
  const [added] = await tx
    .insert(backgroundJobs)
    .values({
      workspaceId: job.workspaceId,
      kind: definition.kind,
      subjectId: job.subjectId,
      onceKey: job.onceKey,
      exclusiveKey: job.exclusiveKey,
      createdByCommandId: job.commandId,
      ...(job.runAfter === undefined ? {} : { runAfter: job.runAfter }),
    })
    .onConflictDoNothing()
    .returning({ id: backgroundJobs.id });
  return added?.id;
}

/** Companies with this kind of work due, the longest waiting first. Owner connection: it reads across companies. */
export async function companiesWithWork(authDb: Db, kind: string): Promise<string[]> {
  const rows = await authDb
    .select({ workspaceId: backgroundJobs.workspaceId })
    .from(backgroundJobs)
    .where(and(eq(backgroundJobs.kind, kind), due))
    .groupBy(backgroundJobs.workspaceId)
    .orderBy(sql`min(${backgroundJobs.runAfter})`)
    .limit(20);
  return rows.map((row) => row.workspaceId);
}

/** Every company in use, for the daily kinds. Owner connection: it reads across companies. */
export async function activeCompanies(authDb: Db): Promise<string[]> {
  const rows = await authDb.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.status, "ACTIVE"));
  return rows.map((row) => row.id);
}

/** Adds the company's job for today, by its own calendar, unless it has one. */
export async function addDailyJob(db: Db, workspaceId: string, definition: JobDefinition): Promise<void> {
  await inWorkspace(db, workspaceId, async (tx) => {
    const day = currentBusinessDate(new Date(), await workspaceTimezone(tx, workspaceId));
    await addJob(tx, definition, { workspaceId, subjectId: workspaceId, onceKey: day });
  });
}

/**
 * Takes the longest waiting due job of a kind in one company. The try is
 * counted now, so a job that kills the process still runs out of tries.
 */
export async function claimJob(db: Db, workspaceId: string, kind: string): Promise<ClaimedJob | undefined> {
  return inWorkspace(db, workspaceId, async (tx) => {
    const next = tx
      .select({ id: backgroundJobs.id })
      .from(backgroundJobs)
      .where(and(eq(backgroundJobs.workspaceId, workspaceId), eq(backgroundJobs.kind, kind), due))
      .orderBy(backgroundJobs.runAfter, backgroundJobs.createdAt)
      .limit(1)
      .for("update", { skipLocked: true });
    const [job] = await tx
      .update(backgroundJobs)
      .set({
        attempts: sql`${backgroundJobs.attempts} + 1`,
        leaseToken: sql`gen_random_uuid()`,
        leaseUntil: sql`now() + make_interval(secs => ${LEASE_SECONDS})`,
        rowVersion: sql`${backgroundJobs.rowVersion} + 1`,
      })
      .where(and(eq(backgroundJobs.workspaceId, workspaceId), sql`${backgroundJobs.id} = (${next})`))
      .returning();
    if (job === undefined || job.leaseToken === null) return undefined;
    if (job.attempts > MAX_ATTEMPTS) {
      await settle(tx, { ...job, leaseToken: job.leaseToken }, { failedAt: sql`now()`, lastErrorCode: INTERRUPTED });
      return undefined;
    }
    return { ...job, leaseToken: job.leaseToken };
  });
}

/** False when the lease was lost: another runner has the job and this one must stop. */
export async function renewLease(db: Db, job: ClaimedJob): Promise<boolean> {
  return inWorkspace(db, job.workspaceId, async (tx) => {
    const renewed = await tx
      .update(backgroundJobs)
      .set({
        leaseUntil: sql`now() + make_interval(secs => ${LEASE_SECONDS})`,
        rowVersion: sql`${backgroundJobs.rowVersion} + 1`,
      })
      .where(held(job))
      .returning({ id: backgroundJobs.id });
    return renewed.length === 1;
  });
}

function held(job: ClaimedJob) {
  return and(
    eq(backgroundJobs.workspaceId, job.workspaceId),
    eq(backgroundJobs.id, job.id),
    eq(backgroundJobs.leaseToken, job.leaseToken),
    unfinished,
  );
}

type Outcome = {
  attempts?: number;
  runAfter?: SQL | Date;
  finishedAt?: SQL;
  failedAt?: SQL;
  lastErrorCode?: string | null;
};

async function settle(tx: TenantTx, job: ClaimedJob, outcome: Outcome): Promise<boolean> {
  const settled = await tx
    .update(backgroundJobs)
    .set({
      ...outcome,
      leaseToken: null,
      leaseUntil: null,
      rowVersion: sql`${backgroundJobs.rowVersion} + 1`,
    })
    .where(held(job))
    .returning({ id: backgroundJobs.id });
  return settled.length === 1;
}

const settleJob = (db: Db, job: ClaimedJob, outcome: Outcome) =>
  inWorkspace(db, job.workspaceId, (tx) => settle(tx, job, outcome));

/** Each of these answers false when the lease was lost and nothing was written. */
export const finishJob = (db: Db, job: ClaimedJob) =>
  settleJob(db, job, { finishedAt: sql`now()`, lastErrorCode: null });

/** Back in the line behind work that is already waiting, so companies take turns. */
export const continueJob = (db: Db, job: ClaimedJob) =>
  settleJob(db, job, { attempts: 0, runAfter: sql`now()`, lastErrorCode: null });

/** A time already past would run the job again and again without a pause. */
export const postponeJob = (db: Db, job: ClaimedJob, at: Date) =>
  settleJob(db, job, {
    attempts: job.attempts - 1,
    runAfter: sql`greatest(${at.toISOString()}::timestamptz, now() + interval '3 seconds')`,
  });

export const stopJob = (db: Db, job: ClaimedJob, code: string) =>
  settleJob(db, job, { failedAt: sql`now()`, lastErrorCode: code });

export function retryJob(db: Db, job: ClaimedJob, code: string): Promise<boolean> {
  const delay = RETRY_DELAYS_SECONDS[job.attempts - 1];
  if (delay === undefined) return stopJob(db, job, code);
  return settleJob(db, job, {
    runAfter: sql`now() + make_interval(secs => ${delay})`,
    lastErrorCode: code,
  });
}
