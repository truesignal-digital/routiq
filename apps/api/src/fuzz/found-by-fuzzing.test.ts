import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../auth/local.js";
import { MAX_DEPTH, storable } from "../edge.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedMember, seedWorkspace } from "../test/seed.js";

/** Each failure the API fuzzer found, kept as a plain example so it reads on its own. */
describe("found by fuzzing", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let token: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    const { workspace } = await seedWorkspace(ctx.db);
    const director = await seedMember(ctx.db, { workspaceId: workspace.id, role: "DIRECTOR", allBranches: true });
    ({ token } = await createSession(ctx.db, { principalId: director.principal.id, workspaceId: workspace.id }));
  });

  afterAll(async () => {
    await ctx?.close();
  });

  const command = (name: string, payload: unknown, raw?: string) =>
    ctx.app.inject({
      method: "POST",
      url: `/v1/commands/${name}`,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      payload: raw ?? JSON.stringify({ version: 1, envelope: { commandId: randomUUID(), idempotencyKey: randomUUID(), origin: "HUMAN_UI" }, payload }),
    });

  const code = (response: { body: string }) => (JSON.parse(response.body) as { error?: { code?: string } }).error?.code;

  it("refuses a U+0000 anywhere in a request instead of crashing on Postgres", async () => {
    const response = await command("lock-period", { periodCode: "2026-01", note: "a\u0000b" });
    expect(response.statusCode).toBe(400);
    expect(code(response)).toBe("VALIDATION_FAILED");
    expect(storable({ list: [{ ["k\u0000"]: 1 }] })).toBe(false);
    expect(storable({ list: [{ k: "plain", emoji: "\ud83d\ude00" }] })).toBe(true);
  });

  it("refuses a lone UTF-16 surrogate, which Postgres jsonb cannot store", async () => {
    const response = await command("lock-period", { periodCode: "2026-01", note: "a\ud800b" });
    expect(response.statusCode, response.body).toBe(400);
    expect(code(response)).toBe("VALIDATION_FAILED");
  });

  const occurredAt = (clientOccurredAt: string) =>
    ctx.app.inject({
      method: "POST",
      url: "/v1/commands/lock-period",
      headers: { authorization: `Bearer ${token}` },
      payload: { version: 1, envelope: { commandId: randomUUID(), idempotencyKey: randomUUID(), origin: "OFFLINE_SYNC", clientOccurredAt }, payload: { periodCode: "2026-02" } },
    });

  it("refuses a time Postgres cannot store, year 0000 or an offset past year 1 or 9999, as invalid", async () => {
    for (const at of ["0000-01-01T00:00:00.000Z", "0001-01-01T00:00:00+00:01", "9999-12-31T23:59:59-05:00"]) {
      const response = await occurredAt(at);
      expect(response.statusCode, `${at}: ${response.body}`).toBe(400);
      expect(code(response), at).toBe("VALIDATION_FAILED");
    }
  });

  it("accepts text that only looks like a year-0000 date", async () => {
    // The edge once refused any string starting "0000-": an asset code, a search, a note (review round 2, N2).
    await seedAsset(ctx.app, token, { assetCode: "0000-01" });
    const search = await ctx.app.inject({ method: "GET", url: "/v1/assets?search=0000-01", headers: { authorization: `Bearer ${token}` } });
    expect(search.statusCode, search.body.slice(0, 200)).toBe(200);
    expect((JSON.parse(search.body) as { items: { assetCode: string }[] }).items.map((item) => item.assetCode)).toContain("0000-01");
  });

  it("refuses a list cursor holding a boundary the server never mints", async () => {
    // A base64url cursor is client-held: a year-0000 time or a NUL in it reached Postgres (review round 2, N4).
    const cursor = (field: string, direction: string, value: unknown) =>
      Buffer.from(JSON.stringify({ field, direction, value, id: randomUUID() })).toString("base64url");
    for (const url of [
      `/v1/activities?cursor=${cursor("startedAt", "desc", "0000-01-01T00:00:00.000Z")}`,
      `/v1/finance/entries?sort=postedAt:desc&cursor=${cursor("postedAt", "desc", "0000-06-01T00:00:00.000Z")}`,
      `/v1/finance/entries?sort=economicDate:asc&cursor=${cursor("economicDate", "asc", "0000-06-01")}`,
      `/v1/assets?cursor=${cursor("assetCode", "asc", "a\u0000b")}`,
    ]) {
      const response = await ctx.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
      expect(response.statusCode, `${url}: ${response.body.slice(0, 200)}`).toBe(400);
      expect(code(response), url).toBe("VALIDATION_FAILED");
    }
  });

  it("reads a vehicle's finance for a month before year 1000", async () => {
    // shiftMonth once wrote the year unpadded ("22-12"), a month no period matches (review round 2, N5).
    const assetId = await seedAsset(ctx.app, token);
    const response = await ctx.app.inject({ method: "GET", url: `/v1/assets/${assetId}/finance?periodCode=0023-01`, headers: { authorization: `Bearer ${token}` } });
    expect(response.statusCode, response.body.slice(0, 200)).toBe(200);
    const { series } = JSON.parse(response.body) as { series: { periodCode: string }[] };
    expect(series.map((month) => month.periodCode)).toEqual(["0022-08", "0022-09", "0022-10", "0022-11", "0022-12", "0023-01"]);
  });

  it("refuses an expectedVersion no row_version can hold, instead of crashing on Postgres", async () => {
    // rename-branch bound 2147483648 against an integer column and answered 500 (review round 3, N6).
    const send = (expectedVersion: number) =>
      ctx.app.inject({
        method: "POST",
        url: "/v1/commands/rename-branch",
        headers: { authorization: `Bearer ${token}` },
        payload: { version: 1, envelope: { commandId: randomUUID(), idempotencyKey: randomUUID(), origin: "HUMAN_UI", expectedVersion }, payload: { branchId: randomUUID(), name: "Douala Port" } },
      });
    for (const version of [2_147_483_648, Number.MAX_SAFE_INTEGER]) {
      const response = await send(version);
      expect(response.statusCode, `${version}: ${response.body}`).toBe(400);
      expect(code(response)).toBe("VALIDATION_FAILED");
    }
    const largest = await send(2_147_483_647);
    expect(largest.statusCode, largest.body).toBeLessThan(500);
  });

  /** A fresh workspace with a director, so stored expenses here meet no other test's. */
  async function freshWorkspace() {
    const { workspace } = await seedWorkspace(ctx.db);
    const director = await seedMember(ctx.db, { workspaceId: workspace.id, role: "DIRECTOR", allBranches: true });
    return (await createSession(ctx.db, { principalId: director.principal.id, workspaceId: workspace.id })).token;
  }

  const expense = (session: string, economicDate: string, amountMinor: number) =>
    ctx.app.inject({
      method: "POST",
      url: "/v1/commands/record-expense",
      headers: { authorization: `Bearer ${session}` },
      payload: {
        version: 1,
        envelope: { commandId: randomUUID(), idempotencyKey: randomUUID(), origin: "HUMAN_UI" },
        payload: { entryId: randomUUID(), branchCode: "DLA", categoryCode: "FUEL", economicDate, amountMinor, paymentMethod: "CASH", postings: [{ amountMinor }] },
      },
    });

  it("reads the to-do list after an expense dated in year 1", async () => {
    // The open month 0001-01 ended on "1-02-01", which the response schema refused (#800).
    const session = await freshWorkspace();
    expect((await expense(session, "0001-01-01", 1000)).statusCode).toBe(200);
    const todo = await ctx.app.inject({ method: "GET", url: "/v1/todo", headers: { authorization: `Bearer ${session}` } });
    expect(todo.statusCode, todo.body.slice(0, 300)).toBe(200);
    const rows = (JSON.parse(todo.body) as { rows: { code: string; since: string }[] }).rows;
    expect(rows.find((row) => row.code === "PERIOD_OPEN")?.since).toBe("0001-02-01T00:00:00.000Z");
  });

  it("reads the to-do list after an issue reported in year 999 or late on 9999-12-31", async () => {
    // currentBusinessDate wrote Intl's "999-06-01" and "10000-01-01" (Douala is UTC+1); days came out NaN (review round 4, N8).
    for (const reportedAt of ["0999-06-01T00:00:00.000Z", "9999-12-31T23:30:00.000Z"]) {
      const session = await freshWorkspace();
      const assetId = await seedAsset(ctx.app, session);
      const report = await ctx.app.inject({
        method: "POST",
        url: "/v1/commands/report-issue",
        headers: { authorization: `Bearer ${session}` },
        payload: {
          version: 1,
          envelope: { commandId: randomUUID(), idempotencyKey: randomUUID(), origin: "OFFLINE_SYNC", clientOccurredAt: reportedAt },
          payload: { issueId: randomUUID(), assetId, description: "brakes", safetyCritical: false },
        },
      });
      expect(report.statusCode, report.body).toBe(200);
      const todo = await ctx.app.inject({ method: "GET", url: "/v1/todo", headers: { authorization: `Bearer ${session}` } });
      expect(todo.statusCode, `${reportedAt}: ${todo.body.slice(0, 300)}`).toBe(200);
    }
  });

  /** A running trip on a fresh vehicle, started at 08:00 on 2026-12-10. */
  async function runningTrip(session: string) {
    const activityId = randomUUID();
    const response = await ctx.app.inject({
      method: "POST",
      url: "/v1/commands/create-activity",
      headers: { authorization: `Bearer ${session}` },
      payload: {
        version: 1,
        envelope: { commandId: randomUUID(), idempotencyKey: randomUUID(), origin: "HUMAN_UI" },
        payload: {
          activityId, branchCode: "DLA", activityTypeCode: "HAULAGE_JOB", templateCode: "TRUCKING",
          primarySegmentId: randomUUID(), primaryAssetId: await seedAsset(ctx.app, session), startedAt: "2026-12-10T08:00:00.000Z",
        },
      },
    });
    expect(response.statusCode, response.body).toBe(200);
    return activityId;
  }

  const send = (session: string, name: string, payload: unknown, expectedVersion?: number) =>
    ctx.app.inject({
      method: "POST",
      url: `/v1/commands/${name}`,
      headers: { authorization: `Bearer ${session}` },
      payload: {
        version: 1,
        envelope: { commandId: randomUUID(), idempotencyKey: randomUUID(), origin: "HUMAN_UI", ...(expectedVersion === undefined ? {} : { expectedVersion }) },
        payload,
      },
    });

  it("refuses closing a trip at or before its start instead of crashing on the segment check", async () => {
    // close-activity stamped the open segment with an end before its start; Postgres refused it (review round 5, N11).
    const session = await freshWorkspace();
    const activityId = await runningTrip(session);
    for (const endedAt of ["2026-12-10T08:00:00.000Z", "2026-12-10T07:00:00.000Z"]) {
      const response = await send(session, "close-activity", { activityId, endedAt }, 1);
      expect(response.statusCode, `${endedAt}: ${response.body}`).toBe(422);
      expect(code(response), endedAt).toBe("VALIDATION_FAILED");
    }
    expect((await send(session, "close-activity", { activityId, endedAt: "2026-12-10T09:00:00.000Z" }, 1)).statusCode).toBeLessThan(500);
  });

  it("refuses a leg number past what Postgres integer holds instead of crashing", async () => {
    // distanceKm, passengerCount and legNo are unbounded in the contract; 2147483648 failed as 22003 (review round 5, N12).
    const session = await freshWorkspace();
    const activityId = await runningTrip(session);
    const leg = { activityId, legNo: 1, origin: { kind: "text", text: "A" }, destination: { kind: "text", text: "B" } };
    for (const extra of [{ distanceKm: 2_147_483_648 }, { passengerCount: 2_147_483_648 }, { legNo: 2_147_483_648 }]) {
      const response = await send(session, "record-movement-leg", { legId: randomUUID(), ...leg, ...extra });
      expect(response.statusCode, `${JSON.stringify(extra)}: ${response.body}`).toBe(400);
      expect(code(response)).toBe("VALIDATION_FAILED");
    }
  });

  it("resolves a place whose proposed id is already taken, in this workspace or another", async () => {
    // places.id is global: a client id already used under another name, or by another tenant, made the
    // place upsert find nothing and throw (review round 6, N13).
    const taken = randomUUID();
    const place = (name: string) => ({ kind: "place", placeId: taken, name });
    const leg = (activityId: string, legNo: number, origin: unknown, destination: unknown) => ({
      legId: randomUUID(), activityId, legNo, origin, destination,
    });
    const first = await freshWorkspace();
    const firstTrip = await runningTrip(first);
    const sameRequest = await send(first, "record-movement-leg", leg(firstTrip, 1, place("Garoua"), place("Maroua")));
    expect(sameRequest.statusCode, sameRequest.body).toBe(200);
    const later = await send(first, "record-movement-leg", leg(firstTrip, 2, place("Yaounde"), { kind: "text", text: "Bafia" }));
    expect(later.statusCode, later.body).toBe(200);
    const other = await freshWorkspace();
    const otherTrip = await runningTrip(other);
    const crossTenant = await send(other, "record-movement-leg", leg(otherTrip, 1, place("Garoua"), { kind: "text", text: "Ngaoundere" }));
    expect(crossTenant.statusCode, crossTenant.body).toBe(200);
  });

  it("refuses a total past the largest safe integer with a stable code instead of crashing", async () => {
    // Two accepted expenses at the contract's maximum sum past what the wire carries (#799).
    const session = await freshWorkspace();
    for (let i = 0; i < 2; i++) expect((await expense(session, "2026-03-01", Number.MAX_SAFE_INTEGER)).statusCode).toBe(200);
    for (const url of ["/v1/todo", "/v1/finance/overview", "/v1/dashboard"]) {
      const response = await ctx.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${session}` } });
      expect(response.statusCode, `${url}: ${response.body.slice(0, 200)}`).toBe(422);
      expect(code(response), url).toBe("TOTAL_TOO_LARGE");
    }
  });

  it("refuses nesting deeper than the contracts describe, without walking it recursively", async () => {
    let deep: unknown = "a\u0000b";
    for (let level = 0; level < 3000; level++) deep = { n: deep };
    expect(storable(deep)).toBe(false);
    let shallow: unknown = "ok";
    for (let level = 0; level < MAX_DEPTH - 1; level++) shallow = { n: shallow };
    expect(storable(shallow)).toBe(true);
    const response = await command("create-branch", { branchId: randomUUID(), code: "DEEP", name: "Deep", extra: deep });
    expect(response.statusCode, response.body.slice(0, 200)).toBe(400);
    expect(code(response)).toBe("VALIDATION_FAILED");
  });

  it("answers a malformed URL with a stable code", async () => {
    for (const url of ["/v1/assets/%E0%A4%A", "/v1/%ZZ"]) {
      const response = await ctx.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
      expect(response.statusCode, url).toBe(400);
      expect(code(response), url).toBe("VALIDATION_FAILED");
    }
  });

  it("reads a date range that ends on 9999-12-31 or starts in year 1", async () => {
    for (const range of ["from=9999-12-31&to=9999-12-31", "from=0001-01-01&to=9999-12-31"]) {
      const response = await ctx.app.inject({ method: "GET", url: `/v1/activities?${range}`, headers: { authorization: `Bearer ${token}` } });
      expect(response.statusCode, `${range}: ${response.body.slice(0, 200)}`).toBe(200);
    }
  });

  it("answers an unparseable or poisoned body with a stable code", async () => {
    for (const raw of ["{", '{"__proto__":{"polluted":true}}']) {
      const response = await command("lock-period", undefined, raw);
      expect(response.statusCode, raw).toBe(400);
      expect(code(response), raw).toBe("VALIDATION_FAILED");
    }
  });

  it("answers an unknown route with a stable code", async () => {
    const response = await ctx.app.inject({ method: "GET", url: "/v1/no-such-read", headers: { authorization: `Bearer ${token}` } });
    expect(response.statusCode).toBe(404);
    expect(code(response)).toBe("REFERENCE_NOT_FOUND");
  });

  it("locks a period in a year before 1000, and refuses year 0", async () => {
    const early = await command("lock-period", { periodCode: "0023-12" });
    expect(early.statusCode, early.body).toBe(200);
    const zero = await command("lock-period", { periodCode: "0000-05" });
    expect(zero.statusCode, zero.body).toBe(400);
    expect(code(zero)).toBe("VALIDATION_FAILED");
  });

  it("refuses a meter reading on an unknown vehicle as a missing reference", async () => {
    const response = await command("record-meter-reading", {
      readingId: randomUUID(),
      assetId: randomUUID(),
      readingType: "ODOMETER",
      value: 0,
      observedAt: "2026-01-01T00:00:00.000Z",
      source: "ACTIVITY_START",
    });
    expect(response.statusCode, response.body).toBe(422);
    expect(code(response)).toBe("REFERENCE_NOT_FOUND");
  });
});
