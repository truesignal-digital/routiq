import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { backgroundJobs, notifications, workspaces } from "../db/schema.js";
import { addDays, currentBusinessDate } from "../reads/business-date.js";
import { apiClient, seedActor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { dailyNoticesJob } from "./daily-notices.js";
import { addDailyJobs, runOneStep } from "./runner.js";

/** Its own database: a runner sees the due work of every company. */
describe("the daily notices job", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let workspaceId: string;
  const deps = () => ({ db: ctx.runtimeDb, authDb: ctx.db, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } });

  beforeAll(async () => {
    ctx = await createTestApp({ isolated: true });
  });
  afterAll(async () => {
    await ctx?.close();
  });

  /** A zone where it is now `hour` o'clock, whatever the time is here. */
  function zoneAt(hour: number): string {
    const ahead = ((hour - new Date().getUTCHours() + 36) % 24) - 12;
    // POSIX names carry the opposite sign: Etc/GMT-3 is three hours ahead.
    return ahead === 0 ? "Etc/GMT" : `Etc/GMT${ahead > 0 ? "-" : "+"}${Math.abs(ahead)}`;
  }

  async function company(hour: number) {
    const timezone = zoneAt(hour);
    await ctx.db.update(workspaces).set({ timezone }).where(eq(workspaces.id, workspaceId));
    const { token } = await seedActor(ctx.db, { workspaceId, role: "ADMIN" });
    const assetId = await seedAsset(ctx.app, token, { assetCode: "VH003" });
    await apiClient(ctx.app).ok(token, "add-or-renew-document", {
      documentId: crypto.randomUUID(),
      assetId,
      documentTypeCode: "INSURANCE",
      expiresAt: addDays(currentBusinessDate(new Date(), timezone), 12),
    });
    await addDailyJobs(deps(), dailyNoticesJob);
    // Every company in this database has its own job for the day.
    while (await runOneStep(deps(), dailyNoticesJob));
    const [job] = await ctx.db.select().from(backgroundJobs).where(eq(backgroundJobs.workspaceId, workspaceId));
    return {
      job: job!,
      timezone,
      told: await ctx.db.select().from(notifications).where(eq(notifications.workspaceId, workspaceId)),
    };
  }

  beforeEach(async () => {
    await ctx.db.delete(backgroundJobs);
    workspaceId = (await seedWorkspace(ctx.db)).workspace.id;
  });

  it("writes the day's notices with the server's own database account, and is then over", async () => {
    const { job, told } = await company(12);
    expect(told.map((row) => row.event)).toEqual(["DOCUMENT_EXPIRING"]);
    expect(told[0]!.createdByCommandId).toBeNull();
    expect(job.finishedAt).not.toBeNull();
  });

  it("waits for six in the morning, in the company's own time zone", async () => {
    const { job, timezone, told } = await company(3);
    expect(told).toEqual([]);
    const { rows } = await ctx.db.execute<{ at: string }>(
      sql`select to_char(${job.runAfter.toISOString()}::timestamptz at time zone ${timezone}, 'HH24:MI') as at`,
    );
    expect(rows[0]!.at).toBe("06:00");
    expect(job.finishedAt).toBeNull();
  });
});
