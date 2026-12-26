import { randomUUID } from "node:crypto";
import { assetLookup } from "@routiq/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assets, branches } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";

describe("GET /v1/assets/lookup", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let company: Awaited<ReturnType<typeof seedWorkspace>>;
  let admin: Actor;

  beforeAll(async () => {
    ctx = await createTestApp();
    company = await seedWorkspace(ctx.db);
    await ctx.db.insert(branches).values({ workspaceId: company.workspace.id, code: "YDE", name: "Yaoundé" });
    admin = await seedActor(ctx.db, { workspaceId: company.workspace.id, role: "ADMIN" });
    const fleet: [assetCode: string, plate: string | null, branchCode?: string][] = [
      ["VH1", "LT 482 AB"],
      ["VH10", "LT 482 ABC"],
      ["VH-7", null],
      ["VH7", null],
      ["VH 8", null],
      ["VH-8", null],
      ["VH20", "CE 100 ZZ", "YDE"],
      ["VH30", "OLD 1"],
      ["100%", null],
      ["VH40", "-"],
    ];
    for (const [assetCode, plate, branchCode] of fleet) {
      const id = await seedAsset(ctx.app, admin.token, { assetCode, ...(branchCode === undefined ? {} : { branchCode }) });
      if (plate !== null) await ctx.db.update(assets).set({ registrationNumber: plate }).where(eq(assets.id, id));
    }
    await ctx.db.update(assets).set({ lifecycleStatus: "SOLD" }).where(eq(assets.assetCode, "VH30"));
  });

  afterAll(async () => ctx.close());

  const ask = (token: string, number: string) =>
    apiClient(ctx.app).get(token, `/v1/assets/lookup?${new URLSearchParams({ number })}`);

  async function found(token: string, number: string): Promise<string[]> {
    const reply = await ask(token, number);
    expect(reply.status).toBe(200);
    return assetLookup.parse(reply.body).vehicles.map((vehicle) => vehicle.assetCode);
  }

  it.each([
    ["VH1", ["VH1"]],
    ["vh1", ["VH1"]],
    ["  vh 1 ", ["VH1"]],
    ["VH10", ["VH10"]],
    ["LT 482 AB", ["VH1"]],
    ["lt-482-ab", ["VH1"]],
    ["lt482abc", ["VH10"]],
    ["OLD1", ["VH30"]],
    ["VH", []],
    ["H1", []],
    ["%", []],
    ["100%", ["100%"]],
    ["-", []],
  ])("reads %j as exactly %j", async (typed, codes) => {
    expect(await found(admin.token, typed)).toEqual(codes);
  });

  it("prefers the number written as typed, and answers every one when none is", async () => {
    expect(await found(admin.token, "vh7")).toEqual(["VH7"]);
    expect(await found(admin.token, "vh-7")).toEqual(["VH-7"]);
    expect((await found(admin.token, "VH8")).sort()).toEqual(["VH 8", "VH-8"]);
  });

  it("finds nothing past the member's branches or in another company", async () => {
    const driver = await seedActor(ctx.db, {
      workspaceId: company.workspace.id,
      role: "DRIVER",
      branchIds: [company.branch.id],
    });
    expect(await found(driver.token, "VH1")).toEqual(["VH1"]);
    expect(await found(driver.token, "VH20")).toEqual([]);
    expect(await found(driver.token, "CE 100 ZZ")).toEqual([]);

    const other = await seedWorkspace(ctx.db);
    const stranger = await seedActor(ctx.db, { workspaceId: other.workspace.id, role: "ADMIN" });
    expect(await found(stranger.token, "VH1")).toEqual([]);
  });

  it("refuses an empty number, one too long and a missing session", async () => {
    expect((await ask(admin.token, "  ")).status).toBe(400);
    expect((await ask(admin.token, "V".repeat(41))).status).toBe(400);
    expect((await ask(randomUUID(), "VH1")).status).toBe(401);
  });
});
