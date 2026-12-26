import { randomUUID } from "node:crypto";
import fc from "fast-check";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../auth/local.js";
import { createTestApp } from "../test/fixture.js";
import { seedMember, seedWorkspace } from "../test/seed.js";
import { currentPeriodCode } from "./periods.js";

/**
 * Model-based checks of the write path through HTTP and the real database.
 * fast-check generates the inputs; a few lines of model say what must happen;
 * the API and Postgres must agree with the model on every run. On a failure
 * fast-check prints the seed and the smallest input that still fails.
 *
 * The model, from ARCHITECTURE.md (§3.4, §5):
 * - an expense commits iff its lines sum exactly to its amount, else 422 POSTINGS_SUM_MISMATCH;
 * - a committed entry's postings sum to its amount in the database;
 * - an exact retry (same key, same payload in any key order) replays the original result;
 * - the same key with a different payload is 409 IDEMPOTENCY_KEY_REUSED and writes nothing.
 */
describe("record-expense against its model", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let token: string;
  const economicDate = `${currentPeriodCode(new Date(), "Africa/Douala")}-15`;

  const send = (payload: Record<string, unknown>, envelope: { commandId: string; idempotencyKey: string }) =>
    ctx.app.inject({
      method: "POST",
      url: "/v1/commands/record-expense",
      headers: { authorization: `Bearer ${token}` },
      payload: { version: 1, envelope: { ...envelope, origin: "HUMAN_UI" }, payload },
    });

  const posted = async (entryId: string) =>
    ((await ctx.db.execute(sql`
      select e.amount_minor::text as amount, coalesce(sum(p.amount_minor), 0)::text as posted, count(p.id)::int as lines
      from financial_entries e left join financial_postings p on p.financial_entry_id = e.id
      where e.id = ${entryId} group by e.amount_minor
    `)).rows as { amount: string; posted: string; lines: number }[])[0];

  beforeAll(async () => {
    ctx = await createTestApp();
    const { workspace } = await seedWorkspace(ctx.db);
    const director = await seedMember(ctx.db, { workspaceId: workspace.id, role: "DIRECTOR", allBranches: true });
    ({ token } = await createSession(ctx.db, { principalId: director.principal.id, workspaceId: workspace.id }));
  });

  afterAll(async () => {
    await ctx?.close();
  });

  /** Lines of an expense, and how far the entry amount is off their sum (0 most of the time). */
  const expense = fc.record({
    lines: fc.array(fc.integer({ min: 1, max: 2_000_000_000 }), { minLength: 1, maxLength: 5 }),
    offBy: fc.oneof({ weight: 3, arbitrary: fc.constant(0) }, { weight: 2, arbitrary: fc.integer({ min: -1_000_000, max: 1_000_000 }) }),
  });

  it("commits exactly the expenses whose lines balance, and the database agrees", async () => {
    await fc.assert(
      fc.asyncProperty(expense, async ({ lines, offBy }) => {
        const amountMinor = lines.reduce((sum, line) => sum + line, 0) + offBy;
        fc.pre(amountMinor >= 1);
        const entryId = randomUUID();
        const response = await send(
          { entryId, branchCode: "DLA", categoryCode: "FUEL", economicDate, amountMinor, paymentMethod: "CASH", postings: lines.map((line) => ({ amountMinor: line })) },
          { commandId: randomUUID(), idempotencyKey: randomUUID() },
        );
        if (offBy === 0) {
          expect(response.statusCode, response.body).toBe(200);
          expect(await posted(entryId)).toEqual({ amount: String(amountMinor), posted: String(amountMinor), lines: lines.length });
        } else {
          expect(response.statusCode, response.body).toBe(422);
          expect(response.json().error.code).toBe("POSTINGS_SUM_MISMATCH");
          expect(await posted(entryId)).toBeUndefined();
        }
      }),
      { numRuns: 25 },
    );
  });

  it("replays an exact retry in any key order, and refuses the key with another payload", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.integer({ min: 1, max: 5_000_000 }), { minLength: 1, maxLength: 4 }), fc.integer({ min: 1, max: 1000 }), async (lines, bump) => {
        const amountMinor = lines.reduce((sum, line) => sum + line, 0);
        const envelope = { commandId: randomUUID(), idempotencyKey: randomUUID() };
        const entryId = randomUUID();
        const payload = { entryId, branchCode: "DLA", categoryCode: "FUEL", economicDate, amountMinor, paymentMethod: "CASH", postings: lines.map((line) => ({ amountMinor: line })) };

        const first = await send(payload, envelope);
        expect(first.statusCode, first.body).toBe(200);

        const reordered = Object.fromEntries(Object.entries(payload).reverse());
        const retry = await send(reordered, envelope);
        expect(retry.statusCode, retry.body).toBe(200);
        expect(retry.json()).toMatchObject({ ...first.json(), idempotentReplay: true });

        const changed = { ...payload, amountMinor: amountMinor + bump, postings: [...payload.postings, { amountMinor: bump }] };
        const reused = await send(changed, envelope);
        expect(reused.statusCode, reused.body).toBe(409);
        expect(reused.json().error.code).toBe("IDEMPOTENCY_KEY_REUSED");
        expect(await posted(entryId)).toEqual({ amount: String(amountMinor), posted: String(amountMinor), lines: lines.length });
      }),
      { numRuns: 15 },
    );
  });
});
