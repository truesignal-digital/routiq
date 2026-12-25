import { randomUUID } from "node:crypto";
import type { DashboardLayoutResponse, PlacedCard, Role } from "@routiq/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../auth/local.js";
import { auditEvents } from "../db/schema.js";
import { createTestApp } from "../test/fixture.js";
import { seedMember, seedWorkspace } from "../test/seed.js";

/**
 * #883: a ledger reader's arrangement of the Dashboard, saved through
 * arrange-my-dashboard over the version last read and read back from
 * GET /v1/dashboards/layout. Nobody sees or changes another's.
 */
describe("the arrangement of the Dashboard (#883)", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let workspaceId: string;
  const tokens = {} as Record<Role | "DIRECTOR_2" | "OTHER_COMPANY", string>;

  beforeAll(async () => {
    ctx = await createTestApp();
    workspaceId = (await seedWorkspace(ctx.db)).workspace.id;
    const session = async (workspace: string, role: Role) => {
      const member = await seedMember(ctx.db, { workspaceId: workspace, role, allBranches: true });
      return (await createSession(ctx.db, { workspaceId: workspace, principalId: member.principal.id })).token;
    };
    for (const role of ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"] as const) {
      tokens[role] = await session(workspaceId, role);
    }
    tokens.DIRECTOR_2 = await session(workspaceId, "DIRECTOR");
    tokens.OTHER_COMPANY = await session((await seedWorkspace(ctx.db)).workspace.id, "DIRECTOR");
  });

  afterAll(async () => {
    await ctx.close();
  });

  const cardsA: PlacedCard[] = [
    { card: "todo", side: "LEFT" },
    { card: "why", side: "RIGHT" },
  ];
  const cardsB: PlacedCard[] = [
    { card: "why", side: "LEFT" },
    { card: "todo", side: "LEFT" },
  ];

  const arrange = (token: string, cards: unknown, expectedVersion?: number, extra: Record<string, unknown> = {}) =>
    ctx.app.inject({
      method: "POST",
      url: "/v1/commands/arrange-my-dashboard",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        version: 1,
        envelope: {
          commandId: randomUUID(),
          idempotencyKey: `idem-${randomUUID()}`,
          origin: "HUMAN_UI",
          ...(expectedVersion === undefined ? {} : { expectedVersion }),
        },
        payload: { cards, ...extra },
      },
    });

  const get = (token: string) =>
    ctx.app.inject({ method: "GET", url: "/v1/dashboards/layout", headers: { authorization: `Bearer ${token}` } });

  async function layout(token: string): Promise<DashboardLayoutResponse> {
    const response = await get(token);
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
  }

  const audit = async (response: { json: () => unknown }) =>
    ctx.db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.workspaceId, workspaceId),
          eq(auditEvents.commandId, (response.json() as { commandId: string }).commandId),
        ),
      );

  it("starts everyone on the standard dashboard at version 0", async () => {
    expect(await layout(tokens.DIRECTOR)).toEqual({ cards: null, version: 0 });
  });

  it("keeps the first arrangement, audited, and gives it back in order", async () => {
    const response = await arrange(tokens.DIRECTOR, cardsA, 0);
    expect(response.statusCode, response.body).toBe(200);
    expect(await layout(tokens.DIRECTOR)).toEqual({ cards: cardsA, version: 1 });
    expect(await audit(response)).toEqual([
      expect.objectContaining({
        eventType: "dashboard.arranged",
        entityType: "dashboard_layout",
        afterState: { cards: cardsA },
        changedFields: ["cards"],
      }),
    ]);
  });

  it("refuses a second device that has not seen the last arrangement, and loses neither", async () => {
    expect((await arrange(tokens.DIRECTOR, cardsB)).json()).toMatchObject({ error: { code: "EXPECTED_VERSION_REQUIRED" } });
    const stale = await arrange(tokens.DIRECTOR, cardsB, 0);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: { code: "VERSION_CONFLICT" } });
    expect(await layout(tokens.DIRECTOR)).toEqual({ cards: cardsA, version: 1 });

    expect((await arrange(tokens.DIRECTOR, cardsB, 1)).statusCode).toBe(200);
    expect(await layout(tokens.DIRECTOR)).toEqual({ cards: cardsB, version: 2 });
  });

  it("keeps one of two first arrangements sent at once and refuses the other", async () => {
    const statuses = (await Promise.all([arrange(tokens.ADMIN, cardsA, 0), arrange(tokens.ADMIN, cardsB, 0)]))
      .map((response) => response.statusCode)
      .sort();
    expect(statuses).toEqual([200, 409]);
    expect((await layout(tokens.ADMIN)).version).toBe(1);
  });

  it("writes nothing new for the same arrangement", async () => {
    const again = await arrange(tokens.DIRECTOR, cardsB, 2);
    expect(again.statusCode).toBe(200);
    expect((await audit(again)).map((event) => event.eventType)).toEqual(["command.no_change"]);
    expect((await layout(tokens.DIRECTOR)).version).toBe(2);
  });

  it("goes back to the standard dashboard, and an undo restores what was there", async () => {
    expect((await arrange(tokens.DIRECTOR, null, 2)).statusCode).toBe(200);
    expect(await layout(tokens.DIRECTOR)).toEqual({ cards: null, version: 3 });
    expect((await arrange(tokens.DIRECTOR, cardsB, 3)).statusCode).toBe(200);
    expect(await layout(tokens.DIRECTOR)).toEqual({ cards: cardsB, version: 4 });
  });

  it("keeps a dashboard with every card taken off apart from the standard one", async () => {
    expect((await arrange(tokens.FINANCE, [], 0)).statusCode).toBe(200);
    expect(await layout(tokens.FINANCE)).toEqual({ cards: [], version: 1 });
  });

  it("refuses a card twice, an unknown card or side, and a payload that names someone", async () => {
    const twice = [...cardsA, { card: "todo", side: "RIGHT" }];
    for (const cards of [twice, [{ card: "weather", side: "LEFT" }], [{ card: "todo", side: "MIDDLE" }], "todo"]) {
      expect((await arrange(tokens.DIRECTOR_2, cards, 0)).statusCode, JSON.stringify(cards)).toBe(400);
    }
    expect((await arrange(tokens.DIRECTOR_2, cardsA, 0, { ownerPrincipalId: randomUUID() })).statusCode).toBe(400);
  });

  it("keeps each person's arrangement their own, in their company", async () => {
    expect(await layout(tokens.DIRECTOR_2)).toEqual({ cards: null, version: 0 });
    expect(await layout(tokens.OTHER_COMPANY)).toEqual({ cards: null, version: 0 });
  });

  it("is refused to who does not read the company's money", async () => {
    for (const role of ["CASHIER", "TECHNICIAN", "DRIVER"] as const) {
      const refused = await arrange(tokens[role], cardsA, 0);
      expect(refused.statusCode, role).toBe(403);
      expect(refused.json()).toMatchObject({ error: { code: "ROLE_FORBIDDEN" } });
      expect((await get(tokens[role])).statusCode, role).toBe(403);
    }
  });
});
