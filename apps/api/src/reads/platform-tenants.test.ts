import { randomUUID } from "node:crypto";
import { TEMPLATE_CODES } from "@routiq/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditEvents, branches, commands, workspaces } from "../db/schema.js";
import { apiClient, seedActor } from "../test/client.js";
import { signedInConsole } from "../test/console.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedMember, seedWorkspace } from "../test/seed.js";
import { asVendor, setModule, setPreset } from "../test/vendor.js";
import { CONSOLE_PAGE_SIZE } from "./platform-tenants.js";

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** What the Console reads about a company, against the table of ADR-0020. */
describe("the Console's company reads", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let ours: Awaited<ReturnType<typeof signedInConsole>>;

  beforeAll(async () => {
    ctx = await createTestApp({ isolated: true });
    ours = await signedInConsole(ctx);
  });

  afterAll(async () => {
    await ours.close();
    await ctx.close();
  });

  async function company(name: string) {
    const { workspace, branch } = await seedWorkspace(ctx.db);
    await ctx.db.update(workspaces).set({ name }).where(eq(workspaces.id, workspace.id));
    return { ...workspace, name, branch };
  }

  const record = async (slug: string) => (await ours.get(`/v1/workspaces/${slug}`)).body;
  const locks = async (slug: string) =>
    Object.fromEntries(
      (await record(slug)).modules.map((module: { code: string; lock: unknown }) => [module.code, module.lock]),
    );

  async function walk<T>(url: string): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      const page: Page<T> = (await ours.get(cursor === null ? url : `${url}?cursor=${cursor}`)).body;
      expect(page.items.length).toBeLessThanOrEqual(CONSOLE_PAGE_SIZE);
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor !== null);
    return items;
  }

  it("answers with a company's setup and nothing of its people or its business", async () => {
    const ngwa = await company("Transports Ngwa");
    await ctx.db.insert(branches).values({ workspaceId: ngwa.id, code: "BFS", name: "Bafoussam", active: false });
    await setPreset(ctx.db, ngwa.id, "PASSENGER_TRANSPORT", false);
    const director = await seedActor(ctx.db, { workspaceId: ngwa.id, role: "DIRECTOR" });
    await seedMember(ctx.db, { workspaceId: ngwa.id, role: "ADMIN", username: "awa.secretaire", pin: "4821" });
    const assetId = await seedAsset(ctx.app, director.token, { assetCode: "CAMION-SECRET" });
    await apiClient(ctx.app).ok(director.token, "report-issue", {
      issueId: randomUUID(),
      assetId,
      description: "Phare cassé à Édéa",
      safetyCritical: false,
    });
    await ours.post("/v1/commands", {
      name: "disable-module",
      version: 3,
      envelope: { commandId: randomUUID(), idempotencyKey: randomUUID(), origin: "HUMAN_UI" },
      payload: { workspaceSlug: ngwa.slug, moduleCode: "FINANCE", reason: "They keep their books elsewhere" },
    });

    const on = (code: string, enabled = true, lock: object | null = null) => ({ code, enabled, lock });
    const setup = {
      slug: ngwa.slug,
      name: "Transports Ngwa",
      createdAt: ngwa.createdAt.toISOString(),
      presets: TEMPLATE_CODES.filter((code) => code !== "PASSENGER_TRANSPORT"),
      modules: [
        on("ASSETS", true, { code: "MODULE_ALWAYS_ON", modules: [] }),
        on("DOCUMENTS"),
        on("FINANCE", false),
        on("ACTIVITIES"),
        on("MAINTENANCE"),
        on("SCHEDULING", false),
        on("INVENTORY", false, { code: "MODULE_DEPENDENCY_DISABLED", modules: ["FINANCE"] }),
        on("PURCHASING", false, { code: "MODULE_DEPENDENCY_DISABLED", modules: ["INVENTORY", "FINANCE"] }),
      ],
      branches: [
        { code: "BFS", name: "Bafoussam", active: false },
        { code: "DLA", name: "Douala", active: true },
      ],
    };
    const [list, one, changes] = await Promise.all(
      ["", `/${ngwa.slug}`, `/${ngwa.slug}/changes`].map((path) => ours.get(`/v1/workspaces${path}`)),
    );
    expect(list!.body.items).toContainEqual(setup);
    expect(one!.body).toEqual(setup);
    expect(changes!.body).toEqual({
      items: [
        {
          commandId: expect.any(String),
          occurredAt: expect.any(String),
          by: "Linus",
          change: { kind: "module", code: "FINANCE", enabled: false },
          reason: "They keep their books elsewhere",
        },
        {
          commandId: expect.any(String),
          occurredAt: expect.any(String),
          by: null,
          change: { kind: "preset", code: "PASSENGER_TRANSPORT", enabled: false },
          reason: null,
        },
      ],
      nextCursor: null,
    });

    for (const { text } of [list!, one!, changes!]) {
      expect(text).not.toMatch(/awa\.secretaire|CAMION-SECRET|Édéa/);
      expect(text).not.toContain(ngwa.id);
      expect(text).not.toContain(director.principalId);
    }
  });

  it("shows every type on for a company from before types were set, as the company app does", async () => {
    const early = await company("Early");
    expect((await record(early.slug)).presets).toEqual([...TEMPLATE_CODES]);
  });

  it("locks a switch exactly while the switch itself is refused", async () => {
    const { id, slug } = await company("Locked");
    expect(await locks(slug)).toMatchObject({ ACTIVITIES: null, FINANCE: null, INVENTORY: null });

    await setModule(ctx.db, id, "INVENTORY", true);
    await setModule(ctx.db, id, "SCHEDULING", true);
    expect(await locks(slug)).toMatchObject({
      ACTIVITIES: { code: "MODULE_STILL_REQUIRED", modules: ["SCHEDULING"] },
      FINANCE: { code: "MODULE_STILL_REQUIRED", modules: ["INVENTORY"] },
      INVENTORY: null,
      PURCHASING: null,
    });

    const refused = await ours.post("/v1/commands", {
      name: "disable-module",
      version: 3,
      envelope: { commandId: randomUUID(), idempotencyKey: randomUUID(), origin: "HUMAN_UI" },
      payload: { workspaceSlug: slug, moduleCode: "FINANCE", reason: "Test" },
    });
    expect(refused).toMatchObject({ status: 409, body: { error: { code: "MODULE_STILL_REQUIRED" } } });
  });

  it("lists every company once, by name, however many pages that takes", async () => {
    const twins = await Promise.all([company("Paged twin"), company("Paged twin")]);
    for (let n = 0; n <= CONSOLE_PAGE_SIZE; n += 1) await company(`Paged ${String(n).padStart(2, "0")}`);

    const paged = (await walk<{ name: string; slug: string }>("/v1/workspaces")).filter(({ name }) => name.startsWith("Paged"));
    expect(paged.map(({ name }) => name)).toEqual([
      ...Array.from({ length: CONSOLE_PAGE_SIZE + 1 }, (_, n) => `Paged ${String(n).padStart(2, "0")}`),
      "Paged twin",
      "Paged twin",
    ]);
    expect(new Set(paged.slice(-2).map(({ slug }) => slug))).toEqual(new Set(twins.map(({ slug }) => slug)));
  });

  it("lists our own changes only, newest first, however many pages that takes", async () => {
    const { id, slug, branch } = await company("Changed");
    const switches = CONSOLE_PAGE_SIZE + 2;
    for (let n = 0; n < switches; n += 1) await setModule(ctx.db, id, "DOCUMENTS", n % 2 === 1);
    // The first type change of an early company also writes down the types it did not touch.
    await setPreset(ctx.db, id, "PASSENGER_TRANSPORT", false);

    // What provisioning recorded, and a switch the company made itself before #362.
    const director = await seedActor(ctx.db, { workspaceId: id, role: "DIRECTOR" });
    for (const [scope, eventType, entityType] of [
      ["PLATFORM", "workspace.provisioned", "workspace"],
      ["WORKSPACE", "module.disabled", "workspace_module"],
    ] as const) {
      const commandId = randomUUID();
      await ctx.db.insert(commands).values({
        id: commandId,
        workspaceId: id,
        scope,
        commandType: "disable-module",
        commandVersion: "1",
        origin: "HUMAN_UI",
        status: "EXECUTED",
        initiatedByPrincipalId: director.principalId,
        idempotencyKey: randomUUID(),
        payload: {},
      });
      await ctx.db.insert(auditEvents).values({
        workspaceId: id,
        commandId,
        eventType,
        scope,
        actorPrincipalId: director.principalId,
        entityType,
        entityId: branch.id,
        afterState: { moduleCode: "FINANCE", enabled: false, directorName: "Awa" },
      });
    }

    const changes = await walk<{ change: { kind: string; code: string; enabled: boolean } }>(`/v1/workspaces/${slug}/changes`);
    expect(changes.map(({ change }) => [change.code, change.enabled])).toEqual([
      ["PASSENGER_TRANSPORT", false],
      ...Array.from({ length: switches }, (_, n) => ["DOCUMENTS", (switches - 1 - n) % 2 === 1]),
    ]);
  });

  it("answers a wrong address or cursor with its own code", async () => {
    const { slug } = await company("Asked");
    const other = await company("Other");
    for (let n = 0; n <= CONSOLE_PAGE_SIZE; n += 1) await setModule(ctx.db, other.id, "DOCUMENTS", n % 2 === 1);
    const { nextCursor } = (await ours.get(`/v1/workspaces/${other.slug}/changes`)).body;
    expect(nextCursor).toEqual(expect.any(String));

    for (const url of ["/v1/workspaces/nobody", "/v1/workspaces/nobody/changes", "/v1/workspaces/%00", "/v1/workspaces/%00/changes"]) {
      expect(await ours.get(url), url).toMatchObject({ status: 404, body: { error: { code: "WORKSPACE_NOT_FOUND" } } });
    }
    const nul = Buffer.from(JSON.stringify({ field: "name", direction: "asc", value: "\0", id: randomUUID() })).toString("base64url");
    for (const url of [
      "/v1/workspaces?cursor=made-up",
      `/v1/workspaces?cursor=${nul}`,
      `/v1/workspaces?cursor=${nextCursor}`,
      "/v1/workspaces?limit=1000",
      `/v1/workspaces/${slug}/changes?cursor=made-up`,
    ]) {
      expect(await ours.get(url), url).toMatchObject({ status: 400, body: { error: { code: "VALIDATION_FAILED" } } });
    }
  });

  it("answers nothing without a session", async () => {
    const { slug } = await company("Closed");
    for (const url of ["/v1/workspaces", `/v1/workspaces/${slug}`, `/v1/workspaces/${slug}/changes`]) {
      const response = await ours.app.inject({ method: "GET", url });
      expect(response.statusCode, url).toBe(401);
      expect(response.json(), url).toEqual({ error: { code: "SESSION_REQUIRED" } });
    }
  });

  it("leaves a switch from the command line unsigned, with its reason", async () => {
    const { slug } = await company("From the command line");
    await asVendor(ctx.db, "disable-module", 3, { workspaceSlug: slug, moduleCode: "DOCUMENTS", reason: "Asked by phone" });
    expect((await ours.get(`/v1/workspaces/${slug}/changes`)).body.items).toMatchObject([
      { by: null, reason: "Asked by phone", change: { code: "DOCUMENTS", enabled: false } },
    ]);
  });
});
