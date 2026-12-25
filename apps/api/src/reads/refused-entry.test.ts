import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { financialEntryDetail, financialEntryListResponse } from "@routiq/contracts";
import { auditEvents, financialEntries } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";

describe("a refused expense", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let cashier: Actor;
  let finance: Actor;
  let director: Actor;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const { workspace } = await seedWorkspace(ctx.db);
    const seat = { workspaceId: workspace.id };
    cashier = await seedActor(ctx.db, { ...seat, role: "CASHIER", displayName: "Clarisse" });
    finance = await seedActor(ctx.db, { ...seat, role: "FINANCE", displayName: "Nadège" });
    director = await seedActor(ctx.db, { ...seat, role: "DIRECTOR", displayName: "Émilienne" });
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function record(actor: Actor, amountMinor: number): Promise<string> {
    const entryId = randomUUID();
    await api.ok(actor.token, "record-expense", {
      entryId,
      branchCode: "DLA",
      categoryCode: "REPAIRS",
      economicDate: "2026-08-20",
      amountMinor,
      paymentMethod: "CASH",
      postings: [{ amountMinor }],
    });
    return entryId;
  }

  async function detail(entryId: string, actor = cashier) {
    const response = await api.get(actor.token, `/v1/finance/entries/${entryId}`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return financialEntryDetail.parse(response.body);
  }

  async function refuse(entryId: string) {
    const { rowVersion } = await detail(entryId, finance);
    await api.ok(
      finance.token,
      "reject-entry",
      { entryId, reason: "Sans reçu" },
      { expectedVersion: rowVersion },
    );
  }

  async function toAnswer(actor = cashier) {
    const response = await api.get(actor.token, "/v1/finance/entries?recordedBy=ME&refused=OPEN");
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return financialEntryListResponse.parse(response.body).entries.map((entry) => entry.id);
  }

  it("names who refused it and stays on its maker's list until the money is recorded again", async () => {
    const refusedId = await record(cashier, 450_000);
    expect(await toAnswer()).toEqual([]);
    await refuse(refusedId);

    expect(await detail(refusedId)).toMatchObject({
      status: "REJECTED",
      rejectedReason: "Sans reçu",
      approval: null,
      rejection: { by: { displayName: "Nadège" }, recordedAgain: null },
    });
    expect(await toAnswer()).toEqual([refusedId]);

    // Another amount, or the same one from somebody else, answers nothing.
    await record(cashier, 120_000);
    await record(director, 450_000);
    expect(await toAnswer()).toEqual([refusedId]);

    const againId = await record(cashier, 450_000);
    const again = await detail(againId);
    expect((await detail(refusedId)).rejection?.recordedAgain).toEqual({
      entryId: againId,
      entryNumber: again.entryNumber,
    });
    expect(await toAnswer()).toEqual([]);

    // Refused a second time: the last refusal alone waits for an answer.
    await refuse(againId);
    expect((await detail(refusedId)).rejection?.recordedAgain?.entryId).toBe(againId);
    expect(await toAnswer()).toEqual([againId]);
  });

  it("leaves the list two weeks after the refusal", async () => {
    const refusedId = await record(cashier, 210_000);
    await refuse(refusedId);
    expect(await toAnswer()).toContain(refusedId);
    await ctx.db
      .update(auditEvents)
      .set({ occurredAt: sql`now() - interval '15 days'` })
      .where(and(eq(auditEvents.entityId, refusedId), eq(auditEvents.eventType, "financial_entry.rejected")));
    expect(await toAnswer()).not.toContain(refusedId);
  });

  it("never takes the refused entry for its own second try when the clock steps back between the two", async () => {
    const refusedId = await record(cashier, 230_000);
    await refuse(refusedId);
    await ctx.db
      .update(auditEvents)
      .set({ occurredAt: sql`now() - interval '1 hour'` })
      .where(and(eq(auditEvents.entityId, refusedId), eq(auditEvents.eventType, "financial_entry.rejected")));
    expect(await toAnswer()).toContain(refusedId);
    expect((await detail(refusedId)).rejection?.recordedAgain).toBeNull();
  });

  it("is not its own answer when the clock stepped back before the refusal", async () => {
    const refusedId = await record(cashier, 330_000);
    await refuse(refusedId);
    await ctx.db
      .update(auditEvents)
      .set({
        occurredAt: sql`(select ${financialEntries.createdAt} - interval '1 second' from ${financialEntries} where ${financialEntries.id} = ${refusedId})`,
      })
      .where(and(eq(auditEvents.entityId, refusedId), eq(auditEvents.eventType, "financial_entry.rejected")));
    expect((await detail(refusedId)).rejection?.recordedAgain).toBeNull();
    expect(await toAnswer()).toContain(refusedId);
  });

  it("refuses any other word for the filter", async () => {
    expect((await api.get(cashier.token, "/v1/finance/entries?refused=ALL")).status).toBe(400);
  });
});
