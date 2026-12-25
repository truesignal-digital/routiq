import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { backgroundJobs, workspaces } from "../db/schema.js";
import { inWorkspace } from "../db/tenant.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";
import { JobTryFailed, type JobDefinition, type JobRun, type StepResult } from "./job.js";
import { addJob, claimJob, finishJob, INTERRUPTED, renewLease, RETRY_DELAYS_SECONDS } from "./queue.js";
import { addDailyJobs, runOneStep, startJobsWithServer } from "./runner.js";

const CLOCK_DIFFERENCE_MS = 1000;

/** Its own database: a runner sees the due work of every company. */
describe("background jobs", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let workspaceId: string;
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  beforeAll(async () => {
    ctx = await createTestApp({ isolated: true });
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(async () => {
    await ctx.db.delete(backgroundJobs);
    workspaceId = (await seedWorkspace(ctx.db)).workspace.id;
  });

  const deps = () => ({ db: ctx.runtimeDb, authDb: ctx.db, log });

  function define(step: (run: JobRun) => StepResult | Promise<StepResult>, kind = "test-job"): JobDefinition {
    return { kind, step: async (run) => step(run) };
  }
  const finished = define(() => ({ state: "finished" }));

  const add = (
    definition: JobDefinition,
    job: Partial<Parameters<typeof addJob>[2]> = {},
    company = workspaceId,
  ) =>
    inWorkspace(ctx.runtimeDb, company, (tx) =>
      addJob(tx, definition, { workspaceId: company, subjectId: randomUUID(), ...job }),
    );

  async function read(id: string | undefined) {
    const [job] = await ctx.db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id ?? ""));
    if (job === undefined) throw new Error("job not found");
    return job;
  }
  /** Lets the time a job is waiting for, or its lease, be over. */
  const pass = (id: string | undefined) =>
    ctx.db
      .update(backgroundJobs)
      .set({
        runAfter: sql`now() - interval '1 second'`,
        leaseUntil: sql`case when lease_token is null then null else now() - interval '1 second' end`,
      })
      .where(eq(backgroundJobs.id, id ?? ""));

  it("disappears with the change that caused it", async () => {
    await expect(
      inWorkspace(ctx.runtimeDb, workspaceId, async (tx) => {
        await addJob(tx, finished, { workspaceId, subjectId: randomUUID() });
        throw new Error("the command failed");
      }),
    ).rejects.toThrow("the command failed");
    expect(await ctx.db.select().from(backgroundJobs)).toEqual([]);
  });

  it("runs a job step by step until it is finished, and only then stops", async () => {
    const attempts: number[] = [];
    let left = 3;
    const job = define((run) => {
      attempts.push(run.attempt);
      left -= 1;
      return left === 0 ? { state: "finished" } : { state: "progress" };
    });
    const id = await add(job);
    while (await runOneStep(deps(), job));
    expect(attempts).toEqual([1, 1, 1]);
    expect(await read(id)).toMatchObject({ failedAt: null, leaseToken: null, lastErrorCode: null });
    expect((await read(id)).finishedAt).not.toBeNull();
  });

  it("gives a job whose process died to another runner, and refuses the first one's result", async () => {
    const id = await add(finished);
    const lost = await claimJob(ctx.runtimeDb, workspaceId, finished.kind);
    if (lost === undefined) throw new Error("not claimed");
    expect(await claimJob(ctx.runtimeDb, workspaceId, finished.kind), "held by its lease").toBeUndefined();

    await pass(id);
    const taken = await claimJob(ctx.runtimeDb, workspaceId, finished.kind);
    expect(taken).toMatchObject({ id, attempts: 2 });
    expect(await renewLease(ctx.runtimeDb, lost)).toBe(false);
    expect(await finishJob(ctx.runtimeDb, lost)).toBe(false);
    expect((await read(id)).finishedAt).toBeNull();
    expect(taken && (await finishJob(ctx.runtimeDb, taken))).toBe(true);
  });

  it("gives one job to one of two runners that ask together", async () => {
    await add(finished);
    const claims = await Promise.all([1, 2, 3, 4].map(() => claimJob(ctx.runtimeDb, workspaceId, finished.kind)));
    expect(claims.filter((claim) => claim !== undefined)).toHaveLength(1);
  });

  it("keeps one job per once key, also when two calls arrive together and after it finished", async () => {
    const ids = await Promise.all([1, 2, 3].map(() => add(finished, { onceKey: "notification-1" })));
    expect(ids.filter((id) => id !== undefined)).toHaveLength(1);
    await runOneStep(deps(), finished);
    expect(await add(finished, { onceKey: "notification-1" })).toBeUndefined();
    expect(await add(define(() => ({ state: "finished" }), "other-kind"), { onceKey: "notification-1" })).toBeDefined();
  });

  it("keeps one unfinished job per exclusive key and frees the key when it ends", async () => {
    const ids = await Promise.all([1, 2, 3].map(() => add(finished, { exclusiveKey: "import" })));
    expect(ids.filter((id) => id !== undefined)).toHaveLength(1);
    const other = (await seedWorkspace(ctx.db)).workspace.id;
    expect(await add(finished, { exclusiveKey: "import" }, other), "another company").toBeDefined();
    while (await runOneStep(deps(), finished));
    expect(await add(finished, { exclusiveKey: "import" })).toBeDefined();
  });

  it("never shows a company's jobs to another company", async () => {
    const id = await add(finished);
    const other = (await seedWorkspace(ctx.db)).workspace.id;
    const seen = await inWorkspace(ctx.runtimeDb, other, (tx) => tx.select().from(backgroundJobs));
    expect(seen).toEqual([]);
    expect(await claimJob(ctx.runtimeDb, other, finished.kind)).toBeUndefined();
    await expect(
      inWorkspace(ctx.runtimeDb, other, (tx) => addJob(tx, finished, { workspaceId, subjectId: randomUUID() })),
    ).rejects.toThrow();
    expect((await read(id)).attempts).toBe(0);
  });

  it("lets companies take turns", async () => {
    const other = (await seedWorkspace(ctx.db)).workspace.id;
    const turns: string[] = [];
    const long = define((run) => {
      turns.push(run.workspaceId);
      return { state: "progress" };
    });
    await add(long);
    await add(long, {}, other);
    for (let step = 0; step < 4; step += 1) await runOneStep(deps(), long);
    expect(turns).toEqual([workspaceId, other, workspaceId, other]);
  });

  it("tries a failed step again later, then stops with its code", async () => {
    const failing = define(() => {
      throw new JobTryFailed("PROVIDER_DOWN");
    });
    const id = await add(failing);
    for (const delay of RETRY_DELAYS_SECONDS) {
      const before = Date.now();
      expect(await runOneStep(deps(), failing)).toBe(true);
      const after = Date.now();
      const job = await read(id);
      expect(job).toMatchObject({ failedAt: null, lastErrorCode: "PROVIDER_DOWN", leaseToken: null });
      expect(job.runAfter.getTime()).toBeGreaterThan(before + delay * 1000 - CLOCK_DIFFERENCE_MS);
      expect(job.runAfter.getTime()).toBeLessThan(after + delay * 1000 + CLOCK_DIFFERENCE_MS);
      expect(await runOneStep(deps(), failing), "not before its time").toBe(false);
      await pass(id);
    }
    await runOneStep(deps(), failing);
    expect((await read(id)).failedAt).not.toBeNull();
    await pass(id);
    expect(await runOneStep(deps(), failing), "a stopped job stays stopped").toBe(false);
  });

  it("gives up on a step that never returns, and goes on with other companies", async () => {
    const other = (await seedWorkspace(ctx.db)).workspace.id;
    const signals: AbortSignal[] = [];
    const hanging = define((run) => {
      signals.push(run.signal);
      return run.workspaceId === workspaceId ? new Promise<never>(() => {}) : { state: "finished" };
    });
    const id = await add(hanging);
    const next = await add(hanging, {}, other);
    const short = { ...deps(), timing: { stepLimitMs: 50, renewEveryMs: 10_000 } };
    expect(await runOneStep(short, hanging)).toBe(true);
    expect(await read(id)).toMatchObject({ lastErrorCode: "JOB_STEP_TIMEOUT", leaseToken: null, failedAt: null });
    expect(signals[0]?.aborted).toBe(true);
    await runOneStep(deps(), hanging);
    expect((await read(next)).finishedAt).not.toBeNull();
  });

  it("keeps the job of a slow step, and tells the step when another runner has it", async () => {
    let id: string | undefined;
    const otherRunner = randomUUID();
    const slow = define(async (run) => {
      const claimed = (await read(id)).leaseUntil?.getTime() ?? 0;
      await vi.waitFor(async () => expect((await read(id)).leaseUntil?.getTime()).toBeGreaterThan(claimed));
      expect(run.signal.aborted).toBe(false);
      await ctx.db.update(backgroundJobs).set({ leaseToken: otherRunner }).where(eq(backgroundJobs.id, id ?? ""));
      return new Promise<never>(() => {});
    });
    id = await add(slow);
    expect(await runOneStep({ ...deps(), timing: { stepLimitMs: 60_000, renewEveryMs: 20 } }, slow)).toBe(true);
    const job = await read(id);
    expect(job, "the other runner's lease is untouched").toMatchObject({
      leaseToken: otherRunner,
      lastErrorCode: null,
    });
  });

  it("does not run a job again at once when it asks for a time already past", async () => {
    const past = define(() => ({ state: "again", at: new Date(0) }));
    await add(past);
    expect(await runOneStep(deps(), past)).toBe(true);
    expect(await runOneStep(deps(), past)).toBe(false);
  });

  it("stops a job that ends the process every time", async () => {
    const id = await add(finished);
    for (let attempt = 0; attempt <= RETRY_DELAYS_SECONDS.length; attempt += 1) {
      expect(await claimJob(ctx.runtimeDb, workspaceId, finished.kind)).toBeDefined();
      await pass(id);
    }
    expect(await claimJob(ctx.runtimeDb, workspaceId, finished.kind)).toBeUndefined();
    expect(await read(id)).toMatchObject({ lastErrorCode: INTERRUPTED });
    expect((await read(id)).failedAt).not.toBeNull();
  });

  it("waits for a given time without using up a try", async () => {
    const tomorrow = new Date(Date.now() + 86_400_000);
    const full = define(() => ({ state: "again", at: tomorrow }));
    const id = await add(full);
    for (let day = 0; day < RETRY_DELAYS_SECONDS.length + 3; day += 1) {
      expect(await runOneStep(deps(), full)).toBe(true);
      expect(await read(id)).toMatchObject({ attempts: 0, failedAt: null, runAfter: tomorrow });
      await pass(id);
    }
  });

  it("stops at once when trying again cannot help", async () => {
    const stopped = define(() => ({ state: "stopped", code: "ACCESS_ENDED" }));
    const id = await add(stopped);
    await runOneStep(deps(), stopped);
    expect(await read(id)).toMatchObject({ lastErrorCode: "ACCESS_ENDED", attempts: 1 });
    expect((await read(id)).failedAt).not.toBeNull();
  });

  it("adds a daily job once, on the company's own day", async () => {
    const far = (await seedWorkspace(ctx.db)).workspace.id;
    const wrong = (await seedWorkspace(ctx.db)).workspace.id;
    const suspended = (await seedWorkspace(ctx.db)).workspace.id;
    await ctx.db.update(workspaces).set({ status: "SUSPENDED" }).where(eq(workspaces.id, suspended));
    await ctx.db.update(workspaces).set({ timezone: "Pacific/Kiritimati" }).where(eq(workspaces.id, workspaceId));
    await ctx.db.update(workspaces).set({ timezone: "Pacific/Pago_Pago" }).where(eq(workspaces.id, far));
    await ctx.db.update(workspaces).set({ timezone: "Nowhere/Nothing" }).where(eq(workspaces.id, wrong));
    const daily: JobDefinition = { ...finished, daily: true };
    await Promise.all([addDailyJobs(deps(), daily), addDailyJobs(deps(), daily)]);
    await addDailyJobs(deps(), daily);

    const day = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
    const jobs = await ctx.db.select().from(backgroundJobs);
    const keys = (company: string) => jobs.filter((job) => job.workspaceId === company).map((job) => job.onceKey);
    expect(keys(workspaceId)).toEqual([day("Pacific/Kiritimati")]);
    expect(keys(far)).toEqual([day("Pacific/Pago_Pago")]);
    expect(day("Pacific/Kiritimati")).not.toBe(day("Pacific/Pago_Pago"));
    expect(keys(wrong)).toEqual([]);
    expect(keys(suspended)).toEqual([]);
  });

  it("starts with the server, and a long job does not hold up another kind", async () => {
    let release = () => {};
    const blocked = new Promise<void>((resolve) => (release = resolve));
    const long = define(async () => {
      await blocked;
      return { state: "finished" };
    }, "run-import");
    let quickRan = () => {};
    const quickDone = new Promise<void>((resolve) => (quickRan = resolve));
    const quick = define(() => {
      quickRan();
      return { state: "finished" };
    }, "send-email");
    const importId = await add(long);
    const emailId = await add(quick);

    const hooks: Record<string, () => Promise<void>> = {};
    const app = { log, addHook: (name: string, hook: () => Promise<void>) => (hooks[name] = hook) };
    startJobsWithServer(app as never, { db: ctx.runtimeDb, authDb: ctx.db }, [long, quick]);
    await hooks["onReady"]?.();
    try {
      await quickDone;
      expect((await read(importId)).finishedAt).toBeNull();
    } finally {
      release();
      await hooks["onClose"]?.();
    }
    expect((await read(emailId)).finishedAt).not.toBeNull();
    expect((await read(importId)).finishedAt, "closing waits for the running step").not.toBeNull();
  });
});
