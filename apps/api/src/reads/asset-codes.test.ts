import { randomUUID } from "node:crypto";
import { assetCodes, type AssetCode } from "@routiq/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assets, branches } from "../db/schema.js";
import { publicOrigin } from "../public-origin.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";

const ORIGIN = "https://fleet.example.test";

describe("GET /v1/assets/codes", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let company: Awaited<ReturnType<typeof seedWorkspace>>;
  let yaoundeId: string;
  let admin: Actor;
  let vh1: string;
  let vh2: string;
  let sold: string;

  beforeAll(async () => {
    ctx = await createTestApp({ publicOrigin: ORIGIN });
    company = await seedWorkspace(ctx.db);
    const [yaounde] = await ctx.db
      .insert(branches)
      .values({ workspaceId: company.workspace.id, code: "YDE", name: "Yaoundé" })
      .returning();
    if (!yaounde) throw new Error("branch insert returned no row");
    yaoundeId = yaounde.id;
    admin = await seedActor(ctx.db, { workspaceId: company.workspace.id, role: "ADMIN" });
    vh2 = await seedAsset(ctx.app, admin.token, { assetCode: "VH2", branchCode: "YDE" });
    vh1 = await seedAsset(ctx.app, admin.token, { assetCode: "VH1" });
    sold = await seedAsset(ctx.app, admin.token, { assetCode: "VH3" });
    await ctx.db.update(assets).set({ lifecycleStatus: "SOLD" }).where(eq(assets.id, sold));
  });

  afterAll(async () => ctx.close());

  async function codes(token: string, query = ""): Promise<AssetCode[]> {
    const reply = await apiClient(ctx.app).get(token, `/v1/assets/codes${query}`);
    expect(reply.status).toBe(200);
    const parsed = assetCodes.parse(reply.body).codes;
    if (parsed === null) throw new Error("the server has a public address, so codes were expected");
    return parsed;
  }

  it("addresses every vehicle still in the fleet by its id and company, in code order", async () => {
    expect(await codes(admin.token)).toEqual([
      {
        id: vh1,
        assetCode: "VH1",
        registrationNumber: null,
        address: `${ORIGIN}/assets/${vh1}?company=${company.workspace.slug}`,
      },
      {
        id: vh2,
        assetCode: "VH2",
        registrationNumber: null,
        address: `${ORIGIN}/assets/${vh2}?company=${company.workspace.slug}`,
      },
    ]);
  });

  it("keeps the address when the plate changes, so a printed code goes on working", async () => {
    const [before] = await codes(admin.token, `?assetId=${vh1}`);
    const [row] = await ctx.db.select().from(assets).where(eq(assets.id, vh1));
    await apiClient(ctx.app).ok(
      admin.token,
      "update-asset-details",
      { assetId: vh1, registrationNumber: "LT 482 KD" },
      { expectedVersion: row?.rowVersion },
    );
    const [after] = await codes(admin.token, `?assetId=${vh1}`);
    expect(after).toEqual({ ...before, registrationNumber: "LT 482 KD" });
  });

  it("narrows to a branch, and never past the branches the member reaches", async () => {
    expect((await codes(admin.token, `?branchId=${yaoundeId}`)).map((code) => code.assetCode)).toEqual(["VH2"]);

    const driver = await seedActor(ctx.db, {
      workspaceId: company.workspace.id,
      role: "DRIVER",
      branchIds: [company.branch.id],
    });
    expect((await codes(driver.token)).map((code) => code.assetCode)).toEqual(["VH1"]);
    expect(await codes(driver.token, `?assetId=${vh2}`)).toEqual([]);
    expect(await codes(driver.token, `?branchId=${yaoundeId}`)).toEqual([]);
  });

  it("gives another company nothing, and a vehicle that left the fleet no code", async () => {
    const other = await seedWorkspace(ctx.db);
    const stranger = await seedActor(ctx.db, { workspaceId: other.workspace.id, role: "ADMIN" });
    expect(await codes(stranger.token)).toEqual([]);
    expect(await codes(stranger.token, `?assetId=${vh1}`)).toEqual([]);
    expect(await codes(admin.token, `?assetId=${sold}`)).toEqual([]);
  });

  it("refuses a malformed query and a missing session", async () => {
    const { get } = apiClient(ctx.app);
    expect((await get(admin.token, "/v1/assets/codes?assetId=VH1")).status).toBe(400);
    expect((await get(randomUUID(), "/v1/assets/codes")).status).toBe(401);
  });
});

describe("GET /v1/assets/codes without a public address", () => {
  it("answers no codes rather than an address nobody can open", async () => {
    const ctx = await createTestApp();
    try {
      const { workspace } = await seedWorkspace(ctx.db);
      const admin = await seedActor(ctx.db, { workspaceId: workspace.id, role: "ADMIN" });
      await seedAsset(ctx.app, admin.token);
      expect(await apiClient(ctx.app).get(admin.token, "/v1/assets/codes")).toEqual({
        status: 200,
        body: { codes: null },
      });
    } finally {
      await ctx.close();
    }
  });
});

describe("publicOrigin", () => {
  it.each([
    ["https://fleet.example.test", ORIGIN],
    ["https://fleet.example.test/", ORIGIN],
    ["https://fleet.example.test/app?x=1", ORIGIN],
    ["http://127.0.0.1:4173", "http://127.0.0.1:4173"],
    [undefined, undefined],
    ["", undefined],
    ["fleet.example.test", undefined],
    ["fleet.example.test:443", undefined],
    ["ftp://fleet.example.test", undefined],
  ])("reads %s as %s", (value, origin) => {
    expect(publicOrigin(value)).toBe(origin);
  });
});
