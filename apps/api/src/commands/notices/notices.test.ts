import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { todoResponse, type TodoCode } from "@routiq/contracts";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { branches, memberships, notifications, workOrders } from "../../db/schema.js";
import { currentBusinessDate } from "../../reads/business-date.js";
import { apiClient, seedActor, type Actor } from "../../test/client.js";
import { createTestApp } from "../../test/fixture.js";
import { seedAsset, seedWorkspace } from "../../test/seed.js";
import { setModule } from "../../test/vendor.js";
import { hasNoticeRule } from "./registry.js";

/** Above the default limit of 100 000, so the work order waits. */
const ABOVE_LIMIT = 400_000;
/** Above every recording band, and inside Finance's decision band. */
const FINANCE_DECIDES = 500_000;
/** Above Finance's decision band: only Direction decides it. */
const DIRECTION_DECIDES = 1_450_000;

/**
 * Who the bell tells, and when (#756): the person whose work is refused and
 * the people who may approve what waits, in the transaction of the action.
 * Who may decide is the To do list's answer too, and the two are compared here.
 */
describe("notices", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let admin: Actor;
  let yaoundeAdmin: Actor;
  let finance: Actor;
  let yaoundeFinance: Actor;
  let technician: Actor;
  let secondTechnician: Actor;
  let driver: Actor;
  let everyone: Array<[string, Actor]>;
  let truck: string;
  const tyre = randomUUID();
  const supplierId = randomUUID();
  const today = currentBusinessDate(new Date(), "Africa/Douala");

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    const [yaounde] = await ctx.db.insert(branches).values({ workspaceId, code: "YDE", name: "Yaoundé" }).returning();
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    await setModule(ctx.db, workspaceId, "PURCHASING", true);
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN" });
    yaoundeAdmin = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [yaounde!.id] });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    yaoundeFinance = await seedActor(ctx.db, { workspaceId, role: "FINANCE", branchIds: [yaounde!.id] });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    secondTechnician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    driver = await seedActor(ctx.db, { workspaceId, role: "DRIVER" });
    everyone = Object.entries({
      director,
      admin,
      yaoundeAdmin,
      finance,
      yaoundeFinance,
      technician,
      secondTechnician,
      driver,
    });
    truck = await seedAsset(ctx.app, director.token, { assetCode: "VH003" });
    await api.ok(admin.token, "create-inventory-item", { id: tyre, name: "Pneu 315/80 R22.5", unit: "PIECE" });
    await api.ok(admin.token, "record-opening-stock", {
      movementId: randomUUID(),
      itemId: tyre,
      branchCode: "DLA",
      quantity: 6,
      unitPriceMinor: 150_000,
      economicDate: today,
    });
    await api.ok(admin.token, "register-supplier", { supplierId, displayName: "Pneus du Wouri", kind: "PARTS_SELLER" });
  });

  afterAll(async () => {
    await ctx?.close();
  });

  /** Every notice of one record, oldest first, by the name of who it tells. */
  async function told(entityId: string) {
    const rows = await ctx.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.entityId, entityId)))
      .orderBy(asc(notifications.createdAt));
    return rows
      .map((row) => ({
        who: everyone.find(([, actor]) => actor.membershipId === row.membershipId)?.[0],
        event: row.event,
        settled: row.settledAt !== null,
        facts: row.facts,
      }))
      .sort((a, b) => Number(b.settled) - Number(a.settled) || String(a.who).localeCompare(String(b.who)));
  }

  const names = async (entityId: string, event: string) =>
    (await told(entityId)).filter((row) => row.event === event && !row.settled).map((row) => row.who);

  /** Whose To do list asks for this kind of decision. */
  async function asked(code: TodoCode, ofRecord: (row: { link: { id: string | null } }) => boolean): Promise<string[]> {
    const found: string[] = [];
    for (const [name, actor] of everyone) {
      // A driver has no To do list, so nothing asks them.
      const list = await api.get(actor.token, "/v1/todo");
      if (list.status === 403) continue;
      const { rows } = todoResponse.parse(list.body);
      if (rows.some((row) => row.code === code && ofRecord(row))) found.push(name);
    }
    return found.sort();
  }

  async function askWorkOrder(
    who: Actor,
    options: { description?: string; expectedCostMinor?: number; envelope?: Record<string, unknown> } = {},
  ) {
    const workOrderId = randomUUID();
    const { description = "Embrayage", expectedCostMinor = ABOVE_LIMIT, envelope } = options;
    await api.ok(who.token, "create-work-order", { workOrderId, assetId: truck, description, expectedCostMinor }, envelope);
    return workOrderId;
  }

  async function recordExpense(who: Actor, amountMinor: number, workOrderId?: string) {
    const entryId = randomUUID();
    await api.ok(who.token, "record-expense", {
      entryId,
      branchCode: "DLA",
      categoryCode: "REPAIRS",
      economicDate: today,
      amountMinor,
      paymentMethod: "CASH",
      postings: [{ amountMinor, ...(workOrderId === undefined ? {} : { workOrderId }) }],
    });
    return entryId;
  }

  describe("a work order", () => {
    it("asks whoever may approve it in its branch, as the To do list does, and never who opened it", async () => {
      const workOrderId = await askWorkOrder(admin);
      expect(await names(workOrderId, "WORK_ORDER_WAITING")).toEqual(["director"]);
      expect(await asked("WORK_ORDERS_TO_APPROVE", (row) => row.link.id === workOrderId)).toEqual(["director"]);
      await api.ok(director.token, "approve-work-order", { workOrderId }, { expectedVersion: 1 });

      const byTechnician = await askWorkOrder(technician);
      expect(await names(byTechnician, "WORK_ORDER_WAITING")).toEqual(["admin", "director"]);
      expect(await asked("WORK_ORDERS_TO_APPROVE", (row) => row.link.id === byTechnician)).toEqual(["admin", "director"]);
      expect((await told(byTechnician))[0]!.facts).toMatchObject({
        assetId: truck,
        assetCode: "VH003",
        description: "Embrayage",
        amountMinor: ABOVE_LIMIT,
        currency: "XAF",
      });
      await api.ok(admin.token, "approve-work-order", { workOrderId: byTechnician }, { expectedVersion: 1 });
    });

    it("tells who opened it that it was refused, once, and settles what the approvers were asked", async () => {
      const workOrderId = await askWorkOrder(technician);
      await api.ok(admin.token, "reject-work-order", { workOrderId, reason: "Devis trop cher" }, { expectedVersion: 1 });
      const rows = await told(workOrderId);
      expect(rows.map(({ who, event, settled }) => [who, event, settled])).toEqual([
        ["admin", "WORK_ORDER_WAITING", true],
        ["director", "WORK_ORDER_WAITING", true],
        ["technician", "WORK_ORDER_REFUSED", false],
      ]);
      expect(rows.at(-1)!.facts).toMatchObject({ assetCode: "VH003", reason: "Devis trop cher" });
    });

    it("asks nobody when nothing waits", async () => {
      expect(await told(await askWorkOrder(technician, { expectedCostMinor: 45_000 }))).toEqual([]);
    });

    it("writes one notice when the same command is sent twice", async () => {
      const envelope = { commandId: randomUUID(), idempotencyKey: `twice-${randomUUID()}` };
      const payload = { workOrderId: randomUUID(), assetId: truck, description: "Pont", expectedCostMinor: ABOVE_LIMIT };
      await api.ok(technician.token, "create-work-order", payload, envelope);
      expect(await api.ok(technician.token, "create-work-order", payload, envelope)).toMatchObject({ idempotentReplay: true });
      expect(await names(payload.workOrderId, "WORK_ORDER_WAITING")).toEqual(["admin", "director"]);
      await api.ok(admin.token, "approve-work-order", { workOrderId: payload.workOrderId }, { expectedVersion: 1 });
    });

    it("leaves nothing behind when the command fails", async () => {
      const name = `fail_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
      // Fails at COMMIT, so the notices have been written by then.
      await ctx.db.execute(sql.raw(`
        CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced'; END $$;
        CREATE CONSTRAINT TRIGGER ${name} AFTER INSERT ON notifications DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW WHEN (NEW.workspace_id = '${workspaceId}') EXECUTE FUNCTION ${name}();
      `));
      const workOrderId = randomUUID();
      const payload = { workOrderId, assetId: truck, description: "Culasse", expectedCostMinor: ABOVE_LIMIT };
      try {
        expect((await api.send(technician.token, "create-work-order", payload)).status).toBe(500);
      } finally {
        await ctx.db.execute(sql.raw(`DROP TRIGGER ${name} ON notifications; DROP FUNCTION ${name}();`));
      }
      expect(await told(workOrderId)).toEqual([]);
      expect(await ctx.db.select().from(workOrders).where(eq(workOrders.id, workOrderId))).toEqual([]);
    });

    it("tells nobody about rows an import brings in", async () => {
      const workOrderId = await askWorkOrder(technician, { envelope: { origin: "CSV_IMPORT" } });
      expect(await told(workOrderId)).toEqual([]);
      await api.ok(admin.token, "approve-work-order", { workOrderId }, { expectedVersion: 1 });
    });
  });

  describe("a finished repair", () => {
    async function finished(who: Actor) {
      await api.ok(director.token, "update-approval-threshold", { commandType: "complete-work-order", amountMaxMinor: 50_000 });
      const workOrderId = await askWorkOrder(technician, { description: "Radiateur" });
      await api.ok(admin.token, "approve-work-order", { workOrderId }, { expectedVersion: 1 });
      await finish(who, workOrderId, 2);
      return workOrderId;
    }
    const finish = (who: Actor, workOrderId: string, expectedVersion: number) =>
      api.ok(
        who.token,
        "complete-work-order",
        { workOrderId, actualCostMinor: 420_000, summary: "Radiateur remplacé" },
        { expectedVersion },
      );

    it("asks for the check, and tells who declared it finished each time it is sent back", async () => {
      const workOrderId = await finished(secondTechnician);
      expect(await names(workOrderId, "REPAIR_WAITING")).toEqual(["admin", "director"]);
      expect(await asked("REPAIRS_TO_APPROVE", (row) => row.link.id === workOrderId)).toEqual(["admin", "director"]);

      for (const [reason, version] of [
        ["Il fuit encore", 3],
        ["Toujours une fuite", 5],
      ] as const) {
        await api.ok(admin.token, "reject-work-order-completion", { workOrderId, reason }, { expectedVersion: version });
        expect(await names(workOrderId, "REPAIR_REFUSED")).toEqual(["secondTechnician"]);
        if (version === 3) await finish(secondTechnician, workOrderId, 4);
      }
      const refusals = (await told(workOrderId)).filter((row) => row.event === "REPAIR_REFUSED");
      expect(refusals.map((row) => [row.who, row.settled, (row.facts as { reason: string }).reason])).toEqual([
        ["secondTechnician", true, "Il fuit encore"],
        ["secondTechnician", false, "Toujours une fuite"],
      ]);
    });

    it("tells who declared it finished when the driver says it is not fixed", async () => {
      const assetId = await seedAsset(ctx.app, director.token);
      const custody = { assetId, custodianMembershipId: driver.membershipId };
      await api.ok(admin.token, "assign-asset", custody, { expectedVersion: 1 });
      const workOrderId = randomUUID();
      const order = { workOrderId, assetId, description: "Freins", expectedCostMinor: 20_000 };
      await api.ok(technician.token, "create-work-order", order);
      const done = { workOrderId, actualCostMinor: 20_000, summary: "Plaquettes changées" };
      const finishedOrder = await api.ok(secondTechnician.token, "complete-work-order", done, { expectedVersion: 1 });

      const notFixed = { workOrderId, reason: "Ça grince toujours", newIssueId: randomUUID() };
      await api.ok(driver.token, "report-repair-not-fixed", notFixed, { expectedVersion: finishedOrder.rowVersion });
      expect(await told(workOrderId)).toMatchObject([
        { who: "secondTechnician", event: "REPAIR_REFUSED", settled: false, facts: { reason: "Ça grince toujours" } },
      ]);
    });

    it("does not ask the person who finished it", async () => {
      const workOrderId = await finished(admin);
      expect(await names(workOrderId, "REPAIR_WAITING")).toEqual(["director"]);
      await api.ok(director.token, "approve-work-order-closure", { workOrderId }, { expectedVersion: 3 });
      expect(await names(workOrderId, "REPAIR_WAITING")).toEqual([]);
    });
  });

  describe("a vehicle that changes branch", () => {
    async function parked(options: { waitsFor: "approval" | "check" }) {
      const assetId = await seedAsset(ctx.app, director.token);
      const workOrderId = randomUUID();
      const order = { workOrderId, assetId, description: "Boîte de vitesses", expectedCostMinor: ABOVE_LIMIT };
      await api.ok(technician.token, "create-work-order", order);
      if (options.waitsFor === "check") {
        await api.ok(director.token, "update-approval-threshold", { commandType: "complete-work-order", amountMaxMinor: 50_000 });
        await api.ok(director.token, "approve-work-order", { workOrderId }, { expectedVersion: 1 });
        const done = { workOrderId, actualCostMinor: 420_000, summary: "Boîte remplacée" };
        await api.ok(secondTechnician.token, "complete-work-order", done, { expectedVersion: 2 });
      }
      let version = 1;
      const move = async (branchCode: string, envelope: Record<string, unknown> = {}) => {
        const moved = await api.ok(finance.token, "assign-asset", { assetId, branchCode }, { expectedVersion: version, ...envelope });
        version = moved.rowVersion;
      };
      return { workOrderId, move };
    }
    interface Seen {
      entityId: string;
      event: string;
      status: string;
      actorName: string | null;
    }
    /** What a reader's own bell shows of one record. */
    async function seen(who: Actor, entityId: string): Promise<Array<[string, string, string | null]>> {
      const { body } = await api.get(who.token, "/v1/notifications");
      return (body as { items: Seen[] }).items
        .filter((item) => item.entityId === entityId)
        .map((item) => [item.event, item.status, item.actorName]);
    }
    const unread = async (who: Actor) =>
      ((await api.get(who.token, "/v1/notifications/count")).body as { unread: number }).unread;

    it.each([
      ["approval", "WORK_ORDER_WAITING", "WORK_ORDERS_TO_APPROVE", () => technician],
      ["check", "REPAIR_WAITING", "REPAIRS_TO_APPROVE", () => secondTechnician],
    ] as const)("takes a work order waiting for its %s to whoever decides there", async (waitsFor, event, code, asker) => {
      const { workOrderId, move } = await parked({ waitsFor });
      expect(await names(workOrderId, event)).toEqual(["admin", "director"]);
      const before = await unread(yaoundeAdmin);

      await move("YDE");
      // One each: who was asked already is not asked twice.
      expect(await names(workOrderId, event)).toEqual(["admin", "director", "yaoundeAdmin"]);
      expect(await asked(code, (row) => row.link.id === workOrderId)).toEqual(["admin", "director", "yaoundeAdmin"]);
      expect(await seen(yaoundeAdmin, workOrderId)).toEqual([[event, "UNREAD", asker().displayName]]);
      expect(await unread(yaoundeAdmin)).toBe(before + 1);

      await move("DLA");
      expect(await asked(code, (row) => row.link.id === workOrderId)).toEqual(["admin", "director"]);
      expect(await seen(yaoundeAdmin, workOrderId)).toEqual([]);
      expect(await unread(yaoundeAdmin)).toBe(before);
      expect(await seen(admin, workOrderId)).toHaveLength(waitsFor === "check" ? 2 : 1);

      await move("YDE");
      expect(await seen(yaoundeAdmin, workOrderId)).toEqual([[event, "UNREAD", asker().displayName]]);
    });

    it("takes the settled notices too, and asks nobody about what no longer waits", async () => {
      const { workOrderId, move } = await parked({ waitsFor: "approval" });
      await move("YDE");
      await api.ok(admin.token, "approve-work-order", { workOrderId }, { expectedVersion: 1 });
      expect(await seen(yaoundeAdmin, workOrderId)).toMatchObject([["WORK_ORDER_WAITING", "SETTLED", technician.displayName]]);
      await move("DLA");
      expect(await seen(yaoundeAdmin, workOrderId)).toEqual([]);
      expect(await names(workOrderId, "WORK_ORDER_WAITING")).toEqual([]);
    });

    it("moves the notices and tells nobody when an import moved the vehicle", async () => {
      const { workOrderId, move } = await parked({ waitsFor: "approval" });
      await move("YDE", { origin: "CSV_IMPORT" });
      expect(await names(workOrderId, "WORK_ORDER_WAITING")).toEqual(["admin", "director"]);
      const rows = await ctx.db.select().from(notifications).where(eq(notifications.entityId, workOrderId));
      const [yaounde] = await ctx.db.select().from(branches).where(and(eq(branches.workspaceId, workspaceId), eq(branches.code, "YDE")));
      expect(new Set(rows.map((row) => row.branchId))).toEqual(new Set([yaounde!.id]));
    });
  });

  describe("money", () => {
    it("asks who the amount belongs to, as the To do list does", async () => {
      const inBand = await recordExpense(admin, FINANCE_DECIDES);
      expect(await names(inBand, "ENTRY_WAITING")).toEqual(["director", "finance"]);
      await api.ok(finance.token, "approve-entry", { entryId: inBand }, { expectedVersion: 1 });
      expect(await names(inBand, "ENTRY_WAITING")).toEqual([]);

      const above = await recordExpense(admin, DIRECTION_DECIDES);
      expect(await names(above, "ENTRY_WAITING")).toEqual(["director"]);
      expect(await asked("ENTRIES_AWAITING_APPROVAL", () => true)).toEqual(["director"]);
      await api.ok(director.token, "approve-entry", { entryId: above }, { expectedVersion: 1 });
    });

    it("sends a technician, who opens no entry, to the repair the money was for", async () => {
      const workOrderId = await askWorkOrder(technician, { expectedCostMinor: 45_000 });
      const entryId = await recordExpense(technician, FINANCE_DECIDES, workOrderId);
      await api.ok(finance.token, "reject-entry", { entryId, reason: "Reçu illisible" }, { expectedVersion: 1 });
      const refused = (await told(entryId)).filter((row) => row.event === "ENTRY_REFUSED");
      expect(refused).toMatchObject([
        { who: "technician", facts: { reason: "Reçu illisible", amountMinor: FINANCE_DECIDES, repair: { id: workOrderId, assetId: truck } } },
      ]);
    });

    it("never shows a driver the price of a trip through a refusal", async () => {
      const passing = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
      const entryId = randomUUID();
      await api.ok(passing.token, "record-revenue", {
        entryId,
        branchCode: "DLA",
        categoryCode: "FREIGHT_REVENUE",
        economicDate: today,
        amountMinor: DIRECTION_DECIDES,
        paymentMethod: "CASH",
        postings: [{ amountMinor: DIRECTION_DECIDES }],
      });
      await ctx.db.update(memberships).set({ role: "DRIVER" }).where(eq(memberships.id, passing.membershipId));
      await api.ok(director.token, "reject-entry", { entryId, reason: "Prix faux" }, { expectedVersion: 1 });
      expect((await told(entryId)).filter((row) => row.event === "ENTRY_REFUSED")).toEqual([]);
    });
  });

  describe("the store", () => {
    it("asks for a purchase order, and tells who sent it that it was refused", async () => {
      const ids = { orderId: randomUUID(), revisionId: randomUUID() };
      const order = {
        branchCode: "DLA",
        supplierId,
        lines: [{ lineKey: randomUUID(), itemId: tyre, quantity: 2, unitPriceMinor: 125_000 }],
      };
      await api.ok(technician.token, "submit-purchase-order", { ...ids, ...order });
      expect(await names(ids.orderId, "PURCHASE_ORDER_WAITING")).toEqual(["admin", "director"]);
      expect(await asked("PURCHASE_ORDERS_TO_APPROVE", (row) => row.link.id === ids.orderId)).toEqual(["admin", "director"]);

      await api.ok(admin.token, "reject-purchase-order", { ...ids, reason: "Trop cher" }, { expectedVersion: 1 });
      expect(await names(ids.orderId, "PURCHASE_ORDER_WAITING")).toEqual([]);
      expect((await told(ids.orderId)).at(-1)).toMatchObject({
        who: "technician",
        event: "PURCHASE_ORDER_REFUSED",
        facts: { supplierName: "Pneus du Wouri", amountMinor: 250_000, reason: "Trop cher" },
      });
    });

    it("asks the branch that sends the parts, and answers the one that asked", async () => {
      const transferId = randomUUID();
      await api.ok(yaoundeAdmin.token, "submit-transfer-order", {
        transferId,
        sourceBranchCode: "DLA",
        destinationBranchCode: "YDE",
        lines: [{ lineKey: randomUUID(), itemId: tyre, quantity: 2 }],
      });
      expect(await names(transferId, "TRANSFER_WAITING")).toEqual(["admin", "director"]);
      expect(await asked("TRANSFERS_TO_APPROVE", (row) => row.link.id === transferId)).toEqual(["admin", "director"]);
      await api.ok(admin.token, "reject-transfer-order", { transferId, reason: "Plus de stock" }, { expectedVersion: 1 });
      expect((await told(transferId)).at(-1)).toMatchObject({
        who: "yaoundeAdmin",
        event: "TRANSFER_REFUSED",
        facts: { toBranch: "Yaoundé", reason: "Plus de stock" },
      });
    });

    it("asks the Administrator about a technician's count, and not the Director", async () => {
      const countId = randomUUID();
      await api.ok(technician.token, "count-stock", {
        countId,
        itemId: tyre,
        branchCode: "DLA",
        countedQuantity: 5,
        reasonCode: "LOST",
      });
      expect(await names(countId, "COUNT_WAITING")).toEqual(["admin"]);
      expect(await asked("COUNTS_TO_APPROVE", () => true)).toEqual(["admin"]);
      await api.ok(admin.token, "reject-stock-count", { countId, reason: "À recompter" }, { expectedVersion: 1 });
      expect((await told(countId)).at(-1)).toMatchObject({
        who: "technician",
        event: "COUNT_REFUSED",
        facts: { itemName: "Pneu 315/80 R22.5", reason: "À recompter" },
      });
    });
  });

  it("has a rule for every event that asks for a decision or refuses one", () => {
    const folder = fileURLToPath(new URL("..", import.meta.url));
    const types = new Set(
      readdirSync(folder)
        // The lookup also reads names that only old trails still hold.
        .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && file !== "work-order-lookup.ts")
        .flatMap((file) => [...readFileSync(`${folder}${file}`, "utf8").matchAll(/"([a-z_]+)\.([a-z_]*(?:submitted|rejected))"/g)])
        .map((match) => `${match[1]}.${match[2]}`),
    );
    expect(types.size).toBeGreaterThan(8);
    expect([...types].filter((type) => !hasNoticeRule(type.split(".")[0]!, type))).toEqual([]);
  });
});
