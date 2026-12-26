import { randomUUID } from "node:crypto";
import { historyListResponse } from "@routiq/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditEvents, commands, operationalIssues, workspaceModules } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { signedInConsole } from "../test/console.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { asVendor, setModule, vendorOperator } from "../test/vendor.js";
import "../server.js";

/**
 * Module flags are entitlements the vendor grants (ADR-0005, #362): a vendor
 * operator changes them for a named workspace through the platform pipeline,
 * and no tenant role can, whatever the version it sends.
 */
describe("enable-module / disable-module", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let ours: Awaited<ReturnType<typeof signedInConsole>>;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    ours = await signedInConsole(ctx, "Linus");
  });

  afterAll(async () => {
    await ours.close();
    await ctx.close();
  });

  async function tenant() {
    const seeded = await seedWorkspace(ctx.db);
    const director = await seedActor(ctx.db, { workspaceId: seeded.workspace.id, role: "DIRECTOR" });
    const admin = await seedActor(ctx.db, { workspaceId: seeded.workspace.id, role: "ADMIN" });
    return { id: seeded.workspace.id, slug: seeded.workspace.slug, director, admin };
  }

  function toggle(name: "enable-module" | "disable-module", workspaceSlug: string, moduleCode: string, key?: string) {
    return asVendor(ctx.db, name, 2, { workspaceSlug, moduleCode }, key);
  }

  /** A switch in the Console, signed by one of us. */
  function press(
    name: string,
    workspaceSlug: string,
    moduleCode: string,
    over: { version?: number; envelope?: object; payload?: object } = {},
  ) {
    return ours.post("/v1/commands", {
      name,
      version: over.version ?? 3,
      envelope: { commandId: randomUUID(), idempotencyKey: `console-${randomUUID()}`, origin: "HUMAN_UI", ...over.envelope },
      payload: { workspaceSlug, moduleCode, reason: "Asked by phone", ...over.payload },
    });
  }

  function moduleRows(workspaceId: string) {
    return ctx.db.select().from(workspaceModules).where(eq(workspaceModules.workspaceId, workspaceId));
  }

  function reportIssue(actor: Actor, assetId: string, issueId: string = randomUUID()) {
    return api.send(actor.token, "report-issue", {
      issueId,
      assetId,
      description: "Phare cassé",
      safetyCritical: false,
    });
  }

  it("turns a module off and on for the named workspace only, keeping its records", async () => {
    const a = await tenant();
    const b = await tenant();
    const assetOfA = await seedAsset(ctx.app, a.director.token);
    const assetOfB = await seedAsset(ctx.app, b.director.token);
    const kept = randomUUID();
    expect((await reportIssue(a.director, assetOfA, kept)).status).toBe(200);

    expect((await toggle("disable-module", a.slug, "MAINTENANCE")).status).toBe(200);
    const refused = await reportIssue(a.director, assetOfA);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toEqual({ code: "MODULE_DISABLED", metadata: { module: "MAINTENANCE" } });
    expect((await reportIssue(b.director, assetOfB)).status).toBe(200);
    expect(await moduleRows(b.id)).toEqual([]);

    // Off hides the module; it deletes nothing.
    expect(await ctx.db.select().from(operationalIssues).where(eq(operationalIssues.id, kept))).toHaveLength(1);

    const enabled = await toggle("enable-module", a.slug, "MAINTENANCE");
    expect(enabled.body).toMatchObject({ rowVersion: 2 });
    expect((await reportIssue(a.director, assetOfA)).status).toBe(200);
    expect((await moduleRows(a.id)).map((row) => [row.moduleCode, row.enabled])).toEqual([["MAINTENANCE", true]]);
  });

  it("never turns Vehicles off, in any version, and leaves no trace of the try", async () => {
    const a = await tenant();
    const v2 = await toggle("disable-module", a.slug, "ASSETS");
    expect(v2).toMatchObject({
      status: 409,
      body: { error: { code: "MODULE_ALWAYS_ON", metadata: { module: "ASSETS" } } },
    });
    expect((await asVendor(ctx.db, "disable-module", 1, { moduleCode: "ASSETS" })).status).toBe(400);
    expect(await asVendor(ctx.db, "disable-module", 3, { workspaceSlug: a.slug, moduleCode: "ASSETS", reason: "Test" })).toEqual(v2);
    expect(await press("disable-module", a.slug, "ASSETS")).toMatchObject({
      status: 409,
      body: { error: { code: "MODULE_ALWAYS_ON" } },
    });

    expect(await moduleRows(a.id)).toEqual([]);
    expect(await ctx.db.select().from(commands).where(eq(commands.workspaceId, a.id))).toEqual([]);
    expect(await ctx.db.select().from(auditEvents).where(eq(auditEvents.workspaceId, a.id))).toEqual([]);
  });

  it("still answers a retry of a Vehicles switch-off from before the rule with its first result", async () => {
    const a = await tenant();
    const operator = await vendorOperator(ctx.db);
    await setModule(ctx.db, a.id, "ASSETS", false);
    const [row] = await moduleRows(a.id);
    const commandId = randomUUID();
    const idempotencyKey = `before-the-rule-${randomUUID()}`;
    const result = { commandId, recordId: row!.id, rowVersion: 1, warnings: [], idempotentReplay: false };
    await ctx.db.insert(commands).values({
      id: commandId,
      workspaceId: a.id,
      scope: "PLATFORM",
      commandType: "disable-module",
      commandVersion: "2",
      origin: "API",
      status: "EXECUTED",
      initiatedByPrincipalId: operator.principalId,
      idempotencyKey,
      payload: { workspaceSlug: a.slug, moduleCode: "ASSETS" },
      result,
    });

    expect(await toggle("disable-module", a.slug, "ASSETS", idempotencyKey)).toEqual({
      status: 200,
      body: { ...result, idempotentReplay: true },
    });
    expect((await toggle("disable-module", a.slug, "ASSETS")).status).toBe(409);
  });

  it("turns Vehicles back on for a company that had it off, and then keeps it on", async () => {
    const a = await tenant();
    await setModule(ctx.db, a.id, "ASSETS", false);

    // Off already: still refused, and the company stays as it is until we turn it on.
    expect((await toggle("disable-module", a.slug, "ASSETS")).status).toBe(409);
    expect((await moduleRows(a.id)).map((row) => row.enabled)).toEqual([false]);

    expect((await toggle("enable-module", a.slug, "ASSETS")).status).toBe(200);
    expect((await moduleRows(a.id)).map((row) => [row.moduleCode, row.enabled])).toEqual([["ASSETS", true]]);
    expect((await toggle("disable-module", a.slug, "ASSETS")).status).toBe(409);
    expect((await moduleRows(a.id)).map((row) => row.enabled)).toEqual([true]);
  });

  it("files a platform receipt and audit event that the tenant's history shows", async () => {
    const a = await tenant();
    const operator = await vendorOperator(ctx.db);
    const reply = await toggle("disable-module", a.slug, "FINANCE");
    expect(reply.status).toBe(200);
    const { commandId, recordId } = reply.body as { commandId: string; recordId: string };

    const [receipt] = await ctx.db.select().from(commands).where(eq(commands.id, commandId));
    expect(receipt).toMatchObject({
      scope: "PLATFORM",
      workspaceId: a.id,
      commandType: "disable-module",
      commandVersion: "2",
      initiatedByPrincipalId: operator.principalId,
    });
    const events = await ctx.db.select().from(auditEvents).where(eq(auditEvents.commandId, commandId));
    expect(events).toEqual([
      expect.objectContaining({
        scope: "PLATFORM",
        workspaceId: a.id,
        eventType: "module.disabled",
        entityType: "workspace_module",
        entityId: recordId,
        actorPrincipalId: operator.principalId,
        afterState: expect.objectContaining({ moduleCode: "FINANCE", enabled: false }),
      }),
    ]);

    const history = await api.get(a.director.token, `/v1/history/workspace_module/${recordId}`);
    expect(history.status).toBe(200);
    expect(historyListResponse.parse(history.body).items).toEqual([
      expect.objectContaining({
        eventType: "module.disabled",
        actor: { principalId: null, displayName: null, scope: "PLATFORM" },
      }),
    ]);
  });

  it("refuses every tenant role on either version and writes nothing", async () => {
    const a = await tenant();
    for (const actor of [a.director, a.admin]) {
      for (const name of ["enable-module", "disable-module"]) {
        const v1 = await api.send(actor.token, name, { moduleCode: "FINANCE" });
        const v2 = await api.send(actor.token, name, { workspaceSlug: a.slug, moduleCode: "FINANCE" }, {}, 2);
        for (const reply of [v1, v2]) {
          expect(reply.status, name).toBe(403);
          expect(reply.body.error?.code, name).toBe("COMMAND_SCOPE_FORBIDDEN");
        }
      }
    }
    expect(await moduleRows(a.id)).toEqual([]);
  });

  it("refuses a retry of a toggle a tenant made before the move instead of replaying it", async () => {
    const a = await tenant();
    const idempotencyKey = `legacy-${randomUUID()}`;
    await ctx.db.insert(commands).values({
      id: randomUUID(),
      workspaceId: a.id,
      commandType: "disable-module",
      commandVersion: "1",
      origin: "HUMAN_UI",
      status: "EXECUTED",
      initiatedByPrincipalId: a.director.principalId,
      idempotencyKey,
      payload: { moduleCode: "FINANCE" },
    });

    const retry = await api.send(a.director.token, "disable-module", { moduleCode: "FINANCE" }, { idempotencyKey });
    expect(retry.status).toBe(403);
    expect(retry.body.error?.code).toBe("COMMAND_SCOPE_FORBIDDEN");
  });

  it("replays a vendor retry under the same key and refuses the key for another change", async () => {
    const a = await tenant();
    const key = `vendor-${randomUUID()}`;
    const first = await toggle("disable-module", a.slug, "MAINTENANCE", key);
    expect(first.body).toMatchObject({ idempotentReplay: false });
    const replay = await toggle("disable-module", a.slug, "MAINTENANCE", key);
    expect(replay.body).toMatchObject({ idempotentReplay: true, recordId: (first.body as { recordId: string }).recordId });
    const other = await toggle("disable-module", a.slug, "DOCUMENTS", key);
    expect(other.status).toBe(409);
    expect((await moduleRows(a.id)).map((row) => row.moduleCode)).toEqual(["MAINTENANCE"]);
  });

  it("keeps Maintenance's records through off and on, refusing its reads and commands meanwhile", async () => {
    const a = await tenant();
    const assetId = await seedAsset(ctx.app, a.director.token);
    const issueId = randomUUID();
    const workOrderId = randomUUID();
    await api.ok(a.director.token, "report-issue", {
      issueId,
      assetId,
      description: "Frein avant qui grince",
      safetyCritical: true,
    });
    await api.ok(a.director.token, "create-work-order", {
      workOrderId,
      assetId,
      issueId,
      description: "Changer les plaquettes",
      expectedCostMinor: 0,
    });
    const reads = [`/v1/issues/${issueId}`, `/v1/work-orders/${workOrderId}`, "/v1/issues", "/v1/work-orders"];
    const before = await Promise.all(reads.map((url) => api.get(a.director.token, url)));
    expect(before.map((reply) => reply.status)).toEqual([200, 200, 200, 200]);

    expect((await toggle("disable-module", a.slug, "MAINTENANCE")).status).toBe(200);
    for (const url of reads) {
      const off = await api.get(a.director.token, url);
      expect(off, url).toEqual({ status: 403, body: { error: { code: "MODULE_DISABLED", metadata: { module: "MAINTENANCE" } } } });
    }
    const refused = await api.send(a.director.token, "report-issue", {
      issueId: randomUUID(),
      assetId,
      description: "Phare cassé",
      safetyCritical: false,
    });
    expect(refused).toMatchObject({ status: 403, body: { error: { code: "MODULE_DISABLED" } } });

    expect((await toggle("enable-module", a.slug, "MAINTENANCE")).status).toBe(200);
    const after = await Promise.all(reads.map((url) => api.get(a.director.token, url)));
    expect(after).toEqual(before);
  });

  it("keeps Trips on while Scheduling needs it, and Scheduling off until Trips is on", async () => {
    const a = await tenant();
    const state = async () =>
      new Map((await moduleRows(a.id)).map((row) => [row.moduleCode, row.enabled]));

    expect((await toggle("enable-module", a.slug, "SCHEDULING")).status).toBe(200);
    const stillRequired = await toggle("disable-module", a.slug, "ACTIVITIES");
    expect(stillRequired).toMatchObject({
      status: 409,
      body: { error: { code: "MODULE_STILL_REQUIRED", metadata: { module: "ACTIVITIES", requiredBy: ["SCHEDULING"] } } },
    });
    expect(await state()).toEqual(new Map([["SCHEDULING", true]]));

    expect((await toggle("disable-module", a.slug, "SCHEDULING")).status).toBe(200);
    expect((await toggle("disable-module", a.slug, "ACTIVITIES")).status).toBe(200);
    const dependencyOff = await toggle("enable-module", a.slug, "SCHEDULING");
    expect(dependencyOff).toMatchObject({
      status: 409,
      body: { error: { code: "MODULE_DEPENDENCY_DISABLED", metadata: { module: "SCHEDULING", requires: ["ACTIVITIES"] } } },
    });
    expect(await state()).toEqual(new Map([["SCHEDULING", false], ["ACTIVITIES", false]]));

    expect((await toggle("enable-module", a.slug, "ACTIVITIES")).status).toBe(200);
    expect((await toggle("enable-module", a.slug, "SCHEDULING")).status).toBe(200);
  });

  it("keeps CORE always on, names an unknown workspace, and points v1 at the target it lacks", async () => {
    const a = await tenant();
    const core = await toggle("disable-module", a.slug, "CORE");
    expect(core.status).toBe(400);
    expect(core.body).toMatchObject({ error: { code: "VALIDATION_FAILED" } });

    const unknown = await toggle("disable-module", `missing-${randomUUID().slice(0, 6)}`, "FINANCE");
    expect(unknown.body).toMatchObject({
      error: { code: "REFERENCE_NOT_FOUND", metadata: { referenceType: "workspace" } },
    });

    const v1 = await asVendor(ctx.db, "disable-module", 1, { moduleCode: "FINANCE" });
    expect(v1.status).toBe(400);
    expect(v1.body).toMatchObject({
      error: { code: "VALIDATION_FAILED", metadata: { issues: [{ path: ["workspaceSlug"] }] } },
    });
    expect(
      await ctx.db
        .select()
        .from(workspaceModules)
        .where(and(eq(workspaceModules.workspaceId, a.id), eq(workspaceModules.moduleCode, "FINANCE"))),
    ).toEqual([]);
  });

  it.each([undefined, "", "   ", "x".repeat(201)])("refuses a v3 switch whose reason is %j", async (reason) => {
    const a = await tenant();
    const payload = { workspaceSlug: a.slug, moduleCode: "DOCUMENTS", ...(reason === undefined ? {} : { reason }) };
    expect((await asVendor(ctx.db, "disable-module", 3, payload)).body).toMatchObject({
      error: { code: "VALIDATION_FAILED", metadata: { issues: [{ path: ["reason"] }] } },
    });
    expect((await press("disable-module", a.slug, "DOCUMENTS", { payload: { reason } })).status).toBe(400);
    expect(await moduleRows(a.id)).toEqual([]);
  });

  it("keeps the reason where the company reads it, and who of us it was where only we do", async () => {
    const a = await tenant();
    const reply = await press("disable-module", a.slug, "FINANCE", { payload: { reason: "  They keep their books elsewhere " } });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ commandId: expect.any(String) });
    const [event] = await ctx.db.select().from(auditEvents).where(eq(auditEvents.commandId, reply.body.commandId));
    expect(event).toMatchObject({ scope: "PLATFORM", workspaceId: a.id });

    const history = await api.get(a.director.token, `/v1/history/workspace_module/${event!.entityId}`);
    expect(historyListResponse.parse(history.body).items).toEqual([
      expect.objectContaining({
        eventType: "module.disabled",
        actor: { principalId: null, displayName: null, scope: "PLATFORM" },
        note: "They keep their books elsewhere",
      }),
    ]);
    expect(JSON.stringify(history.body)).not.toContain("Linus");
  });

  it("switches one company from the Console, and answers a repeat with the first switch", async () => {
    const a = await tenant();
    const b = await tenant();
    const envelope = { commandId: randomUUID(), idempotencyKey: `console-${randomUUID()}` };
    const first = await press("disable-module", a.slug, "MAINTENANCE", { envelope });
    expect(first).toMatchObject({ status: 200, body: { commandId: envelope.commandId } });
    const repeat = await press("disable-module", a.slug, "MAINTENANCE", { envelope: { ...envelope, commandId: randomUUID() } });
    expect(repeat).toMatchObject({ status: 200, body: { commandId: envelope.commandId } });
    const other = await press("disable-module", a.slug, "DOCUMENTS", { envelope });
    expect(other).toMatchObject({ status: 409, body: { error: { code: "IDEMPOTENCY_KEY_REUSED" } } });

    expect((await moduleRows(a.id)).map((row) => [row.moduleCode, row.enabled, row.rowVersion])).toEqual([["MAINTENANCE", false, 1]]);
    expect(await moduleRows(b.id)).toEqual([]);
    expect(await press("disable-module", "nobody", "DOCUMENTS")).toMatchObject({
      status: 404,
      body: { error: { code: "WORKSPACE_NOT_FOUND" } },
    });
  });

  it("takes from the Console the two module commands, as v3, and nothing else", async () => {
    const a = await tenant();
    const refused = [
      await press("disable-module", a.slug, "DOCUMENTS", { version: 1 }),
      await press("disable-module", a.slug, "DOCUMENTS", { version: 2 }),
      await press("disable-module", a.slug, "DOCUMENTS", { version: 4 }),
      await press("disable-module", a.slug, "DOCUMENTS", { envelope: { origin: "API" } }),
      await press("disable-module", a.slug, "DOCUMENTS", { envelope: { sourceArtifactIds: [] } }),
      await press("disable-module", a.slug, "DOCUMENTS", { payload: { workspaceId: a.id } }),
      await press("disable-module", a.slug, "CORE"),
      await ours.post("/v1/commands", {
        name: "set-template-preset",
        version: 2,
        envelope: { commandId: randomUUID(), idempotencyKey: randomUUID(), origin: "HUMAN_UI" },
        payload: { workspaceSlug: a.slug, presetCode: "TRUCKING", enabled: false },
      }),
      ...(await Promise.all(
        ["provision-workspace", "appoint-director", "report-issue"].map((name) => press(name, a.slug, "DOCUMENTS")),
      )),
    ];
    for (const reply of refused) {
      expect(reply).toMatchObject({ status: 400, body: { error: { code: "VALIDATION_FAILED" } } });
    }
    expect(await ctx.db.select().from(commands).where(eq(commands.workspaceId, a.id))).toEqual([]);
  });

  it("never lets two switches made at once leave a module on without the one it needs", async () => {
    // Each round, one of us turns Scheduling on while another turns off the Trips it needs.
    for (let round = 0; round < 10; round += 1) {
      const a = await tenant();
      const replies = await Promise.all([
        press("enable-module", a.slug, "SCHEDULING"),
        press("disable-module", a.slug, "ACTIVITIES"),
      ]);
      expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
      expect(await moduleRows(a.id)).toHaveLength(1);
    }
  });
});
