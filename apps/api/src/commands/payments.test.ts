import { randomUUID } from "node:crypto";
import {
  financialEntryDetail,
  owedDetailResponse,
  owedResponse,
  paymentListResponse,
  settlementPeopleResponse,
  todoResponse,
  workOrderDetail,
  type OwedResponse,
} from "@routiq/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../db/client.js";
import {
  financialEntries,
  financialPostings,
  payments,
  persons,
  sourceArtifacts,
} from "../db/schema.js";
import { currentBusinessDate } from "../reads/business-date.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { buildServer } from "../server.js";
import type { ObjectStorage } from "../storage/types.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";

const TODAY = currentBusinessDate(new Date(), "Africa/Douala");
const MONTH = TODAY.slice(0, 7);

/** Who paid for a repair, and the payments that settle it (#891, ADR-0019, docs/specs/payments.md). */
describe("paying for a repair", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let db: Db;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let admin: Actor;
  let director: Actor;
  let herve: Actor;
  let clarisse: Actor;
  let nadege: Actor;
  let driver: Actor;
  let truck: string;
  let hervePersonId: string;
  let garageId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    db = ctx.db;
    api = apiClient(ctx.app);
    workspaceId = (await seedWorkspace(db)).workspace.id;
    admin = await seedActor(db, { workspaceId, role: "ADMIN" });
    director = await seedActor(db, { workspaceId, role: "DIRECTOR" });
    herve = await seedActor(db, { workspaceId, role: "TECHNICIAN" });
    clarisse = await seedActor(db, { workspaceId, role: "CASHIER" });
    nadege = await seedActor(db, { workspaceId, role: "FINANCE" });
    driver = await seedActor(db, { workspaceId, role: "DRIVER" });
    truck = await seedAsset(ctx.app, admin.token);
    hervePersonId = await person("Hervé Mbarga", herve.membershipId);
    garageId = randomUUID();
    await api.ok(director.token, "register-supplier", {
      supplierId: garageId,
      displayName: "Garage Akwa",
      kind: "GARAGE",
    });
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function person(displayName: string, membershipId?: string): Promise<string> {
    const personId = randomUUID();
    await api.ok(director.token, "register-person", {
      personId,
      displayName,
      branchCode: "DLA",
      defaultRole: "MECHANIC",
    });
    if (membershipId !== undefined) {
      await db.update(persons).set({ membershipId }).where(eq(persons.id, personId));
    }
    return personId;
  }

  async function openWorkOrder(expectedCostMinor = 45_000): Promise<string> {
    const workOrderId = randomUUID();
    await api.ok(herve.token, "create-work-order", {
      workOrderId,
      assetId: truck,
      description: "Plaquettes avant",
      expectedCostMinor,
    });
    return workOrderId;
  }

  function costLine(amountMinor: number) {
    return { entryId: randomUUID(), categoryCode: "REPAIRS", amountMinor, economicDate: TODAY };
  }

  function sendClose(
    actor: Actor,
    workOrderId: string,
    amounts: number[],
    settlement: Record<string, unknown> | undefined,
  ) {
    const costLines = amounts.map(costLine);
    return {
      costLines,
      reply: api.send(
        actor.token,
        "complete-work-order",
        { workOrderId, costOutcome: "LINES", costLines, ...(settlement === undefined ? {} : { settlement }) },
        { expectedVersion: 1 },
        3,
      ),
    };
  }

  async function finish(settlement: Record<string, unknown>, amounts = [35_000], actor = herve) {
    const workOrderId = await openWorkOrder();
    const { reply, costLines } = sendClose(actor, workOrderId, amounts, settlement);
    const answer = await reply;
    if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
    const entryIds = costLines.map((line) => line.entryId);
    const [entry] = await db.select().from(financialEntries).where(eq(financialEntries.id, entryIds[0]!));
    return { workOrderId, entryIds, settlementId: entry!.settlementId!, warnings: answer.body.warnings };
  }

  function pay(
    actor: Actor,
    settlementId: string,
    amountMinor: number,
    extra: Record<string, unknown> = {},
    envelope: Record<string, unknown> = {},
  ) {
    return api.send(
      actor.token,
      "record-payment",
      {
        paymentId: randomUUID(),
        settlementId,
        direction: "OUT",
        amountMinor,
        method: "CASH",
        paidOn: TODAY,
        ...extra,
      },
      envelope,
    );
  }

  async function state(settlementId: string, actor = nadege) {
    const response = await api.get(actor.token, `/v1/finance/owed/${settlementId}`);
    expect(response.status).toBe(200);
    return owedDetailResponse.parse(response.body);
  }

  async function owedList(actor: Actor, query = ""): Promise<OwedResponse> {
    const response = await api.get(actor.token, `/v1/finance/owed?limit=100${query}`);
    expect(response.status).toBe(200);
    return owedResponse.parse(response.body);
  }

  async function todoFor(actor: Actor, settlementId: string) {
    const response = await api.get(actor.token, "/v1/todo");
    expect(response.status).toBe(200);
    const rows = todoResponse.parse(response.body).rows;
    return rows.find((row) => row.link.kind === "expense_settlement" && row.link.id === settlementId);
  }

  async function cancelEntry(entryId: string) {
    return api.send(
      nadege.token,
      "reverse-entry",
      { reversalEntryId: randomUUID(), originalEntryId: entryId, reasonCode: "WRONG_DETAILS" },
      { expectedVersion: 1 },
      2,
    );
  }

  describe("who paid", () => {
    it.each([
      ["gave more than it cost", 40_000, { kind: "TAKE_BACK", amountMinor: 5_000 }],
      ["gave less than it cost", 30_000, { kind: "GIVE", amountMinor: 5_000 }],
      ["gave what it cost", 35_000, null],
    ])("cash desk %s", async (_case, cashGivenMinor, owed) => {
      const { settlementId, entryIds } = await finish({ paidBy: "CASH_DESK", cashGivenMinor });
      expect(await state(settlementId)).toMatchObject({
        paidBy: "CASH_DESK",
        cashGivenMinor,
        costMinor: 35_000,
        party: { kind: "PERSON", personId: hervePersonId, name: "Hervé Mbarga" },
        owed,
        payments: [],
      });
      const [entry] = await db.select().from(financialEntries).where(eq(financialEntries.id, entryIds[0]!));
      expect(entry!.paymentMethod).toBe("CASH");
    });

    it("the technician: one amount to give for all the lines, shown to the cash desk and not to them", async () => {
      const { settlementId, entryIds, workOrderId } = await finish({ paidBy: "PERSON" }, [20_000, 15_000]);
      expect(await state(settlementId, clarisse)).toMatchObject({
        paidBy: "PERSON",
        owed: { kind: "GIVE", amountMinor: 35_000 },
        isYou: false,
        canPay: true,
        canCancelPayments: false,
        asset: { id: truck },
        workOrder: { id: workOrderId },
      });
      expect(await state(settlementId, herve)).toMatchObject({ isYou: true, canPay: false });

      const rows = await db.select().from(financialEntries).where(eq(financialEntries.settlementId, settlementId));
      expect(rows.map((row) => row.id).sort()).toEqual([...entryIds].sort());
      expect(rows.map((row) => row.paymentMethod)).toEqual(["ON_ACCOUNT", "ON_ACCOUNT"]);

      const detail = workOrderDetail.parse((await api.get(herve.token, `/v1/work-orders/${workOrderId}`)).body);
      expect(detail.settlements).toHaveLength(1);
      expect(detail.settlements![0]).toMatchObject({ owed: { kind: "GIVE", amountMinor: 35_000 }, isYou: true });
      const entry = financialEntryDetail.parse(
        (await api.get(nadege.token, `/v1/finance/entries/${entryIds[0]}`)).body,
      );
      expect(entry.settlement).toMatchObject({ settlementId, owed: { kind: "GIVE", amountMinor: 35_000 } });
    });

    it("somebody else by name; a person with no login can be paid by anyone who pays", async () => {
      const personId = await person("Aïssatou Njoya");
      const { settlementId } = await finish({ paidBy: "PERSON", personId });
      expect(await state(settlementId)).toMatchObject({ party: { kind: "PERSON", personId, name: "Aïssatou Njoya" } });
      expect((await pay(clarisse, settlementId, 35_000)).status).toBe(200);
    });

    it("not paid yet: the garage is the payee of the expense and Finance has it to pay", async () => {
      const { settlementId, entryIds } = await finish({ paidBy: "NOT_PAID", supplierId: garageId });
      expect(await state(settlementId)).toMatchObject({
        party: { kind: "SUPPLIER", supplierId: garageId, name: "Garage Akwa" },
        owed: { kind: "PAY", amountMinor: 35_000 },
      });
      const [entry] = await db.select().from(financialEntries).where(eq(financialEntries.id, entryIds[0]!));
      expect(entry).toMatchObject({ partyId: garageId, counterpartyName: "Garage Akwa", paymentMethod: "ON_ACCOUNT" });
    });

    it("not paid with a typed name, or with none and a warning", async () => {
      const named = await finish({ paidBy: "NOT_PAID", payeeName: "Mécano du carrefour" });
      expect(await state(named.settlementId)).toMatchObject({ party: { kind: "NAME", name: "Mécano du carrefour" } });
      expect(named.warnings).not.toContain("PAYEE_NOT_NAMED");
      const unnamed = await finish({ paidBy: "NOT_PAID" });
      expect(await state(unnamed.settlementId)).toMatchObject({ party: { kind: "NOT_NAMED" } });
      expect(unnamed.warnings).toContain("PAYEE_NOT_NAMED");
    });

    it("must be said once there is a cost, and not otherwise", async () => {
      const workOrderId = await openWorkOrder();
      expect((await sendClose(herve, workOrderId, [35_000], undefined).reply).status).toBe(400);
      const none = await api.send(
        herve.token,
        "complete-work-order",
        { workOrderId, costOutcome: "NO_COST", settlement: { paidBy: "PERSON" } },
        { expectedVersion: 1 },
        3,
      );
      expect(none.status).toBe(400);
      const person = await sendClose(herve, workOrderId, [35_000], { paidBy: "PERSON", personId: randomUUID() }).reply;
      expect(person).toMatchObject({ status: 422, body: { error: { code: "REFERENCE_NOT_FOUND" } } });
      const free = await api.send(
        herve.token,
        "complete-work-order",
        { workOrderId, costOutcome: "NO_COST" },
        { expectedVersion: 1 },
        3,
      );
      expect(free.status).toBe(200);
    });

    it("already paid, the garage may still be named: it goes on the expense and owes nothing", async () => {
      for (const [payee, name] of [
        [{ supplierId: garageId }, "Garage Akwa"],
        [{ counterpartyName: "Garage Bonanjo" }, "Garage Bonanjo"],
      ] as const) {
        const workOrderId = await openWorkOrder();
        const line = costLine(35_000);
        await api.ok(
          herve.token,
          "complete-work-order",
          {
            workOrderId,
            costOutcome: "LINES",
            costLines: [line],
            settlement: { paidBy: "CASH_DESK", cashGivenMinor: 35_000 },
            ...payee,
          },
          { expectedVersion: 1 },
          4,
        );
        const [entry] = await db.select().from(financialEntries).where(eq(financialEntries.id, line.entryId));
        expect(entry).toMatchObject({
          counterpartyName: name,
          partyId: "supplierId" in payee ? garageId : null,
          paymentMethod: "CASH",
        });
        expect(await state(entry!.settlementId!)).toMatchObject({ party: { kind: "PERSON" }, owed: null });
      }
    });

    it("version 2 still closes a repair and says nothing about who paid", async () => {
      const workOrderId = await openWorkOrder();
      const line = { ...costLine(35_000), paymentMethod: "MOMO" };
      await api.ok(
        herve.token,
        "complete-work-order",
        { workOrderId, costOutcome: "LINES", costLines: [line] },
        { expectedVersion: 1 },
        2,
      );
      const [entry] = await db.select().from(financialEntries).where(eq(financialEntries.id, line.entryId));
      expect(entry).toMatchObject({ settlementId: null, paymentMethod: "MOMO" });
      const read = financialEntryDetail.parse(
        (await api.get(nadege.token, `/v1/finance/entries/${line.entryId}`)).body,
      );
      expect(read.settlement).toBeNull();
    });
  });

  describe("the bill that comes after the repair", () => {
    function bill(workOrderId: string | undefined, extra: Record<string, unknown>, actor = herve) {
      const entryId = randomUUID();
      return {
        entryId,
        reply: api.send(
          actor.token,
          "record-expense",
          {
            entryId,
            branchCode: "DLA",
            categoryCode: "REPAIRS",
            economicDate: TODAY,
            amountMinor: 60_000,
            paymentMethod: "CASH",
            postings: [{ assetId: truck, ...(workOrderId === undefined ? {} : { workOrderId }), amountMinor: 60_000 }],
            ...extra,
          },
          {},
          4,
        ),
      };
    }

    it("is owed only once it is approved", async () => {
      const workOrderId = await openWorkOrder();
      const { entryId, reply } = bill(workOrderId, { settlement: { paidBy: "NOT_PAID", supplierId: garageId } });
      expect(await reply).toMatchObject({ status: 200 });
      const [entry] = await db.select().from(financialEntries).where(eq(financialEntries.id, entryId));
      const settlementId = entry!.settlementId!;
      if (entry!.status === "SUBMITTED") {
        expect(await state(settlementId)).toMatchObject({ owed: null, waitingMinor: 60_000, costMinor: 0 });
        await api.ok(nadege.token, "approve-entry", { entryId }, { expectedVersion: 1 });
      }
      expect(await state(settlementId)).toMatchObject({ owed: { kind: "PAY", amountMinor: 60_000 }, waitingMinor: 0 });
    });

    it("says who paid only for a repair, only to those who book its cost, and names one payee", async () => {
      const workOrderId = await openWorkOrder();
      const answer = { settlement: { paidBy: "NOT_PAID", supplierId: garageId } };
      expect((await bill(undefined, answer, director).reply).status).toBe(422);
      expect((await bill(workOrderId, answer, clarisse).reply).status).toBe(403);
      expect((await bill(workOrderId, answer, driver).reply).status).toBe(403);
      expect((await bill(workOrderId, { ...answer, counterpartyName: "Autre garage" }).reply).status).toBe(422);
    });
  });

  describe("paying", () => {
    it("in parts, until nothing is left", async () => {
      const { settlementId } = await finish({ paidBy: "NOT_PAID", supplierId: garageId });
      expect((await pay(nadege, settlementId, 20_000, { method: "BANK", reference: "VIR-17" })).status).toBe(200);
      expect(await state(settlementId)).toMatchObject({ paidMinor: 20_000, owed: { kind: "PAY", amountMinor: 15_000 } });
      expect((await pay(nadege, settlementId, 15_000)).status).toBe(200);
      const done = await state(settlementId);
      expect(done).toMatchObject({ paidMinor: 35_000, owed: null, canPay: false });
      expect(done.payments.map((row) => [row.amountMinor, row.method, row.reference])).toEqual([
        [20_000, "BANK", "VIR-17"],
        [15_000, "CASH", null],
      ]);
      expect((await owedList(nadege)).items.some((row) => row.settlementId === settlementId)).toBe(false);
    });

    it("never more than is owed, and never the wrong way", async () => {
      const { settlementId } = await finish({ paidBy: "PERSON" });
      expect(await pay(clarisse, settlementId, 35_001)).toMatchObject({
        status: 409,
        body: { error: { code: "PAYMENT_OVER_OWED", metadata: { owedMinor: 35_000 } } },
      });
      expect(await pay(clarisse, settlementId, 1_000, { direction: "IN" })).toMatchObject({
        status: 409,
        body: { error: { code: "PAYMENT_WRONG_DIRECTION" } },
      });
    });

    it("takes back the cash that was not spent", async () => {
      const { settlementId } = await finish({ paidBy: "CASH_DESK", cashGivenMinor: 40_000 });
      expect((await pay(clarisse, settlementId, 5_000)).body.error?.code).toBe("PAYMENT_WRONG_DIRECTION");
      expect((await pay(clarisse, settlementId, 2_000, { direction: "IN" })).status).toBe(200);
      expect(await state(settlementId)).toMatchObject({
        settledCostMinor: 35_000,
        paidOutMinor: 38_000,
        owed: { kind: "TAKE_BACK", amountMinor: 3_000 },
      });
      expect((await pay(clarisse, settlementId, 3_000, { direction: "IN" })).status).toBe(200);
      expect(await state(settlementId)).toMatchObject({ owed: null, paidMinor: -5_000, paidOutMinor: 35_000 });
    });

    it.each([
      [{ paidBy: "PERSON" }, 0, "GIVE", 35_000],
      [{ paidBy: "NOT_PAID" }, 0, "PAY", 35_000],
      [{ paidBy: "CASH_DESK", cashGivenMinor: 40_000 }, 40_000, "TAKE_BACK", 5_000],
      [{ paidBy: "CASH_DESK", cashGivenMinor: 20_000 }, 20_000, "GIVE", 15_000],
    ] as const)("%j: cost, money handed over and what is left add up", async (answer, paidOutMinor, kind, amountMinor) => {
      const { settlementId } = await finish(answer);
      const row = (await owedList(nadege)).items.find((item) => item.settlementId === settlementId);
      expect(row).toMatchObject({ settledCostMinor: 35_000, paidOutMinor, owed: { kind, amountMinor } });
    });

    it("cash beyond a cancelled cost still adds up: what was spent stays spent", async () => {
      const { settlementId, entryIds } = await finish({ paidBy: "CASH_DESK", cashGivenMinor: 40_000 });
      expect((await cancelEntry(entryIds[0]!)).status).toBe(200);
      expect(await state(settlementId)).toMatchObject({
        costMinor: 0,
        settledCostMinor: 35_000,
        paidOutMinor: 40_000,
        owed: { kind: "TAKE_BACK", amountMinor: 5_000 },
      });
    });

    it("two payments at the same moment: one passes", async () => {
      const { settlementId } = await finish({ paidBy: "PERSON" });
      const replies = await Promise.all([pay(clarisse, settlementId, 35_000), pay(nadege, settlementId, 35_000)]);
      expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
      expect(await state(settlementId)).toMatchObject({ paidMinor: 35_000, owed: null });
    });

    it("the same command sent twice pays once", async () => {
      const { settlementId } = await finish({ paidBy: "PERSON" });
      const payload = {
        paymentId: randomUUID(),
        settlementId,
        direction: "OUT",
        amountMinor: 35_000,
        method: "CASH",
        paidOn: TODAY,
      };
      const envelope = { commandId: randomUUID(), idempotencyKey: `pay-${randomUUID()}` };
      expect(await api.ok(clarisse.token, "record-payment", payload, envelope)).toMatchObject({ idempotentReplay: false });
      expect(await api.ok(clarisse.token, "record-payment", payload, envelope)).toMatchObject({ idempotentReplay: true });
      expect(await db.select().from(payments).where(eq(payments.settlementId, settlementId))).toHaveLength(1);
    });

    it("nobody confirms a payment to themselves, a Director included", async () => {
      const { settlementId } = await finish({ paidBy: "PERSON" }, [35_000], director);
      expect(await pay(director, settlementId, 35_000)).toMatchObject({
        status: 403,
        body: { error: { code: "PAYMENT_TO_SELF" } },
      });
      expect(await state(settlementId, director)).toMatchObject({ isYou: true, canPay: false, canCancelPayments: false });
      const paymentId = randomUUID();
      expect((await pay(clarisse, settlementId, 35_000, { paymentId })).status).toBe(200);
      const undo = { reversalPaymentId: randomUUID(), originalPaymentId: paymentId, reasonCode: "WRONG_DETAILS" };
      expect((await api.send(director.token, "reverse-payment", undo)).body.error?.code).toBe("PAYMENT_TO_SELF");
    });

    it("a cashier pays in cash or mobile money only, and nobody dates a payment tomorrow", async () => {
      const { settlementId } = await finish({ paidBy: "NOT_PAID", supplierId: garageId });
      for (const method of ["BANK", "OTHER"]) {
        expect(await pay(clarisse, settlementId, 5_000, { method })).toMatchObject({
          status: 403,
          body: { error: { code: "PAYMENT_METHOD_NOT_ALLOWED" } },
        });
      }
      for (const method of ["CASH", "MOMO", "OM"]) {
        expect((await pay(clarisse, settlementId, 5_000, { method })).status).toBe(200);
      }
      const later = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
      expect((await pay(nadege, settlementId, 5_000, { paidOn: later })).status).toBe(422);
    });

    it("a closed month does not stop it: it keeps its day and counts for today", async () => {
      await api.ok(nadege.token, "lock-period", { periodCode: "2025-03" });
      const { settlementId } = await finish({ paidBy: "PERSON" });
      expect((await pay(clarisse, settlementId, 10_000, { paidOn: "2025-03-12" })).status).toBe(200);
      expect((await pay(clarisse, settlementId, 10_000, { paidOn: "2025-04-12" })).status).toBe(200);
      expect((await state(settlementId)).payments.map((row) => [row.paidOn, row.countsOn])).toEqual([
        ["2025-03-12", TODAY],
        ["2025-04-12", "2025-04-12"],
      ]);
    });

    it.each(["TECHNICIAN", "ADMIN", "DRIVER"] as const)("%s cannot pay", async (role) => {
      const { settlementId } = await finish({ paidBy: "NOT_PAID" });
      const actor = { TECHNICIAN: herve, ADMIN: admin, DRIVER: driver }[role];
      expect(await pay(actor, settlementId, 1_000)).toMatchObject({
        status: 403,
        body: { error: { code: "ROLE_FORBIDDEN" } },
      });
    });

    it("stays inside the branches of whoever pays or reads", async () => {
      const { settlementId } = await finish({ paidBy: "NOT_PAID" });
      const branchId = randomUUID();
      await api.ok(director.token, "create-branch", { branchId, code: "YDE", name: "Yaoundé" });
      const elsewhere = await seedActor(db, { workspaceId, role: "CASHIER", branchIds: [branchId] });
      expect((await pay(elsewhere, settlementId, 1_000)).status).toBe(403);
      expect((await api.get(elsewhere.token, `/v1/finance/owed/${settlementId}`)).status).toBe(404);
      expect((await owedList(elsewhere)).items).toEqual([]);
    });

    it("stays inside the company", async () => {
      const { settlementId } = await finish({ paidBy: "NOT_PAID" });
      const other = (await seedWorkspace(db)).workspace.id;
      const stranger = await seedActor(db, { workspaceId: other, role: "DIRECTOR" });
      expect((await pay(stranger, settlementId, 1_000)).status).toBeGreaterThanOrEqual(400);
      expect((await api.get(stranger.token, `/v1/finance/owed/${settlementId}`)).status).toBe(404);
      expect(await db.select().from(payments).where(eq(payments.settlementId, settlementId))).toEqual([]);
    });

    it("keeps its proof of payment, readable by those who read the payment", async () => {
      const { settlementId } = await finish({ paidBy: "PERSON" });
      const artifactId = randomUUID();
      await db.insert(sourceArtifacts).values({
        id: artifactId,
        workspaceId,
        storageKey: `ws/${workspaceId}/finalized-artifacts/${artifactId}/${artifactId.replaceAll("-", "")}`,
        sha256: artifactId.replaceAll("-", ""),
        mimeType: "image/jpeg",
        sizeBytes: 2048n,
        originalFileName: "recu.jpg",
        uploadedByPrincipalId: clarisse.principalId,
      });
      expect((await pay(clarisse, settlementId, 35_000, {}, { sourceArtifactIds: [artifactId] })).status).toBe(200);
      const [payment] = (await state(settlementId, herve)).payments;
      expect(payment!.files.map((file) => file.artifactId)).toEqual([artifactId]);
      const url = `/v1/finance/payments/${payment!.id}/files/${artifactId}/download-url`;
      const other = await seedActor(db, { workspaceId, role: "TECHNICIAN" });
      const storage = {
        presignPut: async () => "https://storage.test/put",
        presignGet: async (key: string) => `https://storage.test/get/${key}`,
        getObject: async () => null,
        putObject: async () => undefined,
      } satisfies ObjectStorage;
      const withFiles = buildServer({ db: ctx.runtimeDb, authDb: db, storage, logger: false });
      try {
        const files = apiClient(withFiles);
        expect((await files.get(clarisse.token, url)).status).toBe(200);
        expect((await files.get(herve.token, url)).status).toBe(200);
        expect((await files.get(other.token, url)).body).toMatchObject({ error: { code: "REFERENCE_NOT_FOUND" } });
        expect((await files.get(driver.token, url)).status).toBe(403);
      } finally {
        await withFiles.close();
      }
    });
  });

  describe("cancelling", () => {
    it("a payment: the amount is owed again, the payment stays, and only once", async () => {
      const { settlementId } = await finish({ paidBy: "PERSON" });
      const paymentId = randomUUID();
      expect((await pay(clarisse, settlementId, 35_000, { paymentId, paidOn: "2026-01-15" })).status).toBe(200);
      const undo = () => ({ reversalPaymentId: randomUUID(), originalPaymentId: paymentId, reasonCode: "WRONG_DETAILS" });
      expect((await api.send(clarisse.token, "reverse-payment", undo())).status).toBe(403);
      const first = undo();
      expect((await api.send(nadege.token, "reverse-payment", first)).status).toBe(200);
      expect((await api.send(nadege.token, "reverse-payment", undo())).body.error?.code).toBe("PAYMENT_ALREADY_CANCELLED");
      const cancelTheCancellation = { ...undo(), originalPaymentId: first.reversalPaymentId };
      expect((await api.send(nadege.token, "reverse-payment", cancelTheCancellation)).body.error?.code).toBe(
        "PAYMENT_ALREADY_CANCELLED",
      );
      const after = await state(settlementId);
      expect(after).toMatchObject({ paidMinor: 0, owed: { kind: "GIVE", amountMinor: 35_000 } });
      expect(after.payments).toMatchObject([
        { id: paymentId, amountMinor: 35_000, paidOn: "2026-01-15", cancelledByPaymentId: first.reversalPaymentId },
        { amountMinor: -35_000, paidOn: TODAY, reversesPaymentId: paymentId, reasonCode: "WRONG_DETAILS" },
      ]);
    });

    it("an expense already paid: the payment goes first", async () => {
      const { settlementId, entryIds } = await finish({ paidBy: "NOT_PAID", supplierId: garageId });
      const paymentId = randomUUID();
      await pay(nadege, settlementId, 20_000, { paymentId });
      expect(await cancelEntry(entryIds[0]!)).toMatchObject({
        status: 409,
        body: { error: { code: "ENTRY_HAS_PAYMENTS", metadata: { paidMinor: 20_000, owedAfterMinor: 0 } } },
      });
      await api.ok(nadege.token, "reverse-payment", {
        reversalPaymentId: randomUUID(),
        originalPaymentId: paymentId,
        reasonCode: "WRONG_DETAILS",
      });
      expect((await cancelEntry(entryIds[0]!)).status).toBe(200);
      expect(await state(settlementId)).toMatchObject({ costMinor: 0, owed: null });
    });

    it("one of two lines, when what is left still covers what was paid", async () => {
      const { settlementId, entryIds } = await finish({ paidBy: "PERSON" }, [20_000, 15_000]);
      await pay(clarisse, settlementId, 20_000);
      expect((await cancelEntry(entryIds[1]!)).status).toBe(200);
      expect(await state(settlementId)).toMatchObject({ costMinor: 20_000, owed: null });
    });

    it("cancelling an expense and paying it at the same moment: one passes", async () => {
      const { settlementId, entryIds } = await finish({ paidBy: "PERSON" });
      const replies = await Promise.all([pay(clarisse, settlementId, 35_000), cancelEntry(entryIds[0]!)]);
      expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
      const after = await state(settlementId);
      expect(after.owed).toBeNull();
      expect(after.costMinor).toBe(after.paidMinor);
    });
  });

  describe("an expense still waiting for a yes", () => {
    async function waiting(settlement: Record<string, unknown>) {
      const workOrderId = await openWorkOrder();
      await api.ok(
        herve.token,
        "complete-work-order",
        { workOrderId, costOutcome: "INVOICE_PENDING" },
        { expectedVersion: 1 },
        3,
      );
      const entryId = randomUUID();
      await api.ok(
        herve.token,
        "record-expense",
        {
          entryId,
          branchCode: "DLA",
          categoryCode: "REPAIRS",
          economicDate: TODAY,
          amountMinor: 35_000,
          paymentMethod: "CASH",
          description: "Facture reçue après la réparation",
          postings: [{ assetId: truck, workOrderId, amountMinor: 35_000 }],
          settlement,
        },
        {},
        4,
      );
      const [entry] = await db.select().from(financialEntries).where(eq(financialEntries.id, entryId));
      expect(entry!.status).toBe("SUBMITTED");
      return { entryId, settlementId: entry!.settlementId! };
    }

    it("owes nothing and takes no payment until it is approved", async () => {
      const { entryId, settlementId } = await waiting({ paidBy: "PERSON" });
      expect(await state(settlementId)).toMatchObject({ owed: null, waitingMinor: 35_000 });
      expect((await pay(clarisse, settlementId, 1_000)).body.error?.code).toBe("PAYMENT_OVER_OWED");
      await api.ok(nadege.token, "approve-entry", { entryId }, { expectedVersion: 1 });
      expect(await state(settlementId)).toMatchObject({ owed: { kind: "GIVE", amountMinor: 35_000 }, waitingMinor: 0 });
    });

    it("corrected while it waits, it keeps the answer: payee and payment method stay", async () => {
      const { entryId, settlementId } = await waiting({ paidBy: "NOT_PAID", supplierId: garageId });
      const [entry] = await db.select().from(financialEntries).where(eq(financialEntries.id, entryId));
      const [posting] = await db
        .select()
        .from(financialPostings)
        .where(eq(financialPostings.financialEntryId, entryId));
      const correct = (change: Record<string, unknown>) =>
        api.send(
          herve.token,
          "update-pending-entry",
          {
            entryId,
            categoryCode: "REPAIRS",
            economicDate: TODAY,
            amountMinor: 30_000,
            paymentMethod: "CASH",
            description: "Facture corrigée",
            postings: [{ assetId: truck, workOrderId: posting!.workOrderId, amountMinor: 30_000 }],
            ...change,
          },
          { expectedVersion: entry!.rowVersion },
        );
      expect((await correct({ counterpartyName: "Garage Bonanjo" })).status).toBe(422);
      expect(await correct({})).toMatchObject({ status: 200 });
      const [after] = await db.select().from(financialEntries).where(eq(financialEntries.id, entryId));
      expect(after).toMatchObject({ settlementId, paymentMethod: "ON_ACCOUNT", counterpartyName: "Garage Akwa" });
      expect(await state(settlementId)).toMatchObject({ owed: null, waitingMinor: 30_000 });
    });

    it("refused, it is a debt of nobody", async () => {
      for (const settlement of [{ paidBy: "PERSON" }, { paidBy: "CASH_DESK", cashGivenMinor: 35_000 }]) {
        const { entryId, settlementId } = await waiting(settlement);
        await api.ok(nadege.token, "reject-entry", { entryId, reason: "Pas de reçu" }, { expectedVersion: 1 });
        expect(await state(settlementId)).toMatchObject({ owed: null, waitingMinor: 0, costMinor: 0 });
      }
    });
  });

  it("a payment moves no cost: truck, month, supplier spend and postings stay as they were", async () => {
    const { settlementId } = await finish({ paidBy: "NOT_PAID", supplierId: garageId });
    const read = async () =>
      Promise.all(
        [
          `/v1/assets/${truck}/finance?periodCode=${MONTH}`,
          "/v1/finance/summary",
          "/v1/finance/overview?range=THIS_MONTH",
          `/v1/finance/supplier-spend?month=${MONTH}`,
        ].map(async (path) => {
          const response = await api.get(nadege.token, path);
          expect(response.status).toBe(200);
          return { ...(response.body as object), asOf: null };
        }),
      );
    const postings = () =>
      db.select().from(financialPostings).where(eq(financialPostings.workspaceId, workspaceId));
    const [before, postingsBefore] = [await read(), await postings()];
    expect((await pay(nadege, settlementId, 35_000)).status).toBe(200);
    expect(await read()).toEqual(before);
    expect(await postings()).toEqual(postingsBefore);
  });

  describe("what is owed", () => {
    it("lists the oldest first with a total per kind, filters, and pages", async () => {
      const name = `Garage ${randomUUID().slice(0, 6)}`;
      const first = await finish({ paidBy: "NOT_PAID", payeeName: name });
      const second = await finish({ paidBy: "NOT_PAID", payeeName: name }, [10_000]);
      const found = await owedList(nadege, `&q=${encodeURIComponent(name)}`);
      expect(found.items.map((row) => row.settlementId)).toEqual([first.settlementId, second.settlementId]);
      expect(found.totals).toEqual([{ kind: "PAY", currency: "XAF", count: 2, amountMinor: 45_000 }]);
      expect((await owedList(nadege, `&q=${encodeURIComponent(name)}&kind=GIVE`)).items).toEqual([]);
      const back = await finish({ paidBy: "CASH_DESK", cashGivenMinor: 50_000 });
      expect((await owedList(nadege, "&kind=TAKE_BACK")).items.map((row) => row.settlementId)).toContain(back.settlementId);

      const page = async (cursor?: string) =>
        owedResponse.parse(
          (
            await api.get(
              nadege.token,
              `/v1/finance/owed?limit=1&q=${encodeURIComponent(name)}${cursor === undefined ? "" : `&cursor=${encodeURIComponent(cursor)}`}`,
            )
          ).body,
        );
      const one = await page();
      const two = await page(one.nextCursor!);
      expect([one.items[0]!.settlementId, two.items[0]!.settlementId]).toEqual([first.settlementId, second.settlementId]);
      expect(two.nextCursor).toBeNull();
    });

    it("a technician reads only what concerns them; a driver nothing", async () => {
      const garage = await finish({ paidBy: "NOT_PAID" });
      const own = await finish({ paidBy: "PERSON" });
      const items = (await owedList(herve)).items;
      expect(items.every((row) => row.isYou)).toBe(true);
      const ids = items.map((row) => row.settlementId);
      expect(ids).toContain(own.settlementId);
      expect(ids).not.toContain(garage.settlementId);
      expect((await api.get(driver.token, "/v1/finance/owed")).status).toBe(403);
      expect((await api.get(herve.token, `/v1/finance/owed/${garage.settlementId}`)).status).toBe(404);
    });

    it("lists the payments themselves, the last recorded first, and says which were cancelled", async () => {
      const name = `Garage ${randomUUID().slice(0, 6)}`;
      const { settlementId, workOrderId } = await finish({ paidBy: "NOT_PAID", payeeName: name });
      const [early, late] = [randomUUID(), randomUUID()];
      expect((await pay(nadege, settlementId, 20_000, { paymentId: early, method: "BANK", reference: "VIR-88" })).status).toBe(200);
      expect((await pay(nadege, settlementId, 15_000, { paymentId: late })).status).toBe(200);
      const undo = { reversalPaymentId: randomUUID(), originalPaymentId: late, reasonCode: "WRONG_DETAILS" };
      expect((await api.send(nadege.token, "reverse-payment", undo)).status).toBe(200);

      const page = async (actor: Actor, query: string) => {
        const response = await api.get(actor.token, `/v1/finance/payments?${query}`);
        expect(response.status).toBe(200);
        return paymentListResponse.parse(response.body);
      };
      const search = `search=${encodeURIComponent(name)}`;
      const found = await page(nadege, search);
      expect(found.items).toMatchObject([
        { id: late, settlementId, amountMinor: 15_000, cancelled: true },
        { id: early, amountMinor: 20_000, method: "BANK", paidOn: TODAY, cancelled: false, workOrder: { id: workOrderId } },
      ]);
      expect(found.items).toHaveLength(2);
      expect((await page(nadege, "search=vir-88")).items.map(({ id }) => id)).toEqual([early]);

      const one = await page(nadege, `${search}&limit=1`);
      const two = await page(nadege, `${search}&limit=1&cursor=${encodeURIComponent(one.nextCursor!)}`);
      expect([one.items[0]!.id, two.items[0]!.id, two.nextCursor]).toEqual([late, early, null]);
      expect((await api.get(nadege.token, "/v1/finance/payments?cursor=nope")).status).toBe(400);

      // A garage paid is not the technician's own money.
      expect((await page(herve, search)).items).toEqual([]);
      expect((await api.get(driver.token, "/v1/finance/payments")).status).toBe(403);
      const other = (await seedWorkspace(db)).workspace.id;
      const stranger = await seedActor(db, { workspaceId: other, role: "DIRECTOR" });
      expect((await page(stranger, "")).items).toEqual([]);
      const branchId = randomUUID();
      await api.ok(director.token, "create-branch", { branchId, code: "KRI", name: "Kribi" });
      const elsewhere = await seedActor(db, { workspaceId, role: "FINANCE", branchIds: [branchId] });
      expect((await page(elsewhere, "")).items).toEqual([]);
      expect((await page(nadege, `${search}&branchId=${branchId}`)).items).toEqual([]);
    });

    it("a technician finds the payment they were given back", async () => {
      const { settlementId } = await finish({ paidBy: "PERSON" });
      const paymentId = randomUUID();
      expect((await pay(clarisse, settlementId, 35_000, { paymentId })).status).toBe(200);
      const response = await api.get(herve.token, "/v1/finance/payments?limit=100");
      expect(paymentListResponse.parse(response.body).items.map(({ id }) => id)).toContain(paymentId);
    });

    it("offers the people of the company to whoever says who paid", async () => {
      const response = await api.get(herve.token, "/v1/finance/settlement-people");
      const { me, people } = settlementPeopleResponse.parse(response.body);
      expect(me).toEqual({ personId: hervePersonId, name: "Hervé Mbarga" });
      expect(people.some((row) => row.personId === hervePersonId)).toBe(false);
      expect((await api.get(clarisse.token, "/v1/finance/settlement-people")).status).toBe(403);
    });
  });

  describe("To do", () => {
    // Its own company: only the oldest few of each kind have their own row.
    it("names who to pay, to the ones who pay, never to the person concerned", async () => {
      const own = (await seedWorkspace(db)).workspace.id;
      const chief = await seedActor(db, { workspaceId: own, role: "ADMIN" });
      const desk = await seedActor(db, { workspaceId: own, role: "CASHIER" });
      const books = await seedActor(db, { workspaceId: own, role: "FINANCE" });
      const tech = await seedActor(db, { workspaceId: own, role: "TECHNICIAN", displayName: `tech-${randomUUID().slice(0, 6)}` });
      const vehicle = await seedAsset(ctx.app, chief.token);
      const close = async (settlement: Record<string, unknown>) => {
        const workOrderId = randomUUID();
        await api.ok(tech.token, "create-work-order", {
          workOrderId,
          assetId: vehicle,
          description: "Vidange",
          expectedCostMinor: 45_000,
        });
        const line = costLine(35_000);
        await api.ok(
          tech.token,
          "complete-work-order",
          { workOrderId, costOutcome: "LINES", costLines: [line], settlement },
          { expectedVersion: 1 },
          3,
        );
        const [entry] = await db.select().from(financialEntries).where(eq(financialEntries.id, line.entryId));
        return entry!.settlementId!;
      };
      const garage = await close({ paidBy: "NOT_PAID", payeeName: "Garage Akwa" });
      const back = await close({ paidBy: "CASH_DESK", cashGivenMinor: 40_000 });
      const give = await close({ paidBy: "PERSON" });

      expect(await todoFor(desk, give)).toMatchObject({
        code: "MONEY_TO_GIVE",
        params: {
          paidTo: tech.displayName,
          amountMinor: 35_000,
          currency: "XAF",
          days: 0,
          assetCodes: [expect.any(String)],
          description: "Vidange",
        },
      });
      expect((await owedList(books)).totals.map((total) => total.kind)).toEqual(["GIVE", "TAKE_BACK", "PAY"]);
      expect(await todoFor(desk, back)).toMatchObject({ code: "MONEY_TO_TAKE_BACK", params: { amountMinor: 5_000 } });
      expect(await todoFor(desk, garage)).toBeUndefined();
      expect(await todoFor(books, garage)).toMatchObject({ code: "MONEY_TO_PAY", params: { paidTo: "Garage Akwa" } });
      expect(await todoFor(tech, give)).toBeUndefined();

      await api.ok(desk.token, "record-payment", {
        paymentId: randomUUID(),
        settlementId: give,
        direction: "OUT",
        amountMinor: 35_000,
        method: "CASH",
        paidOn: TODAY,
      });
      expect(await todoFor(desk, give)).toBeUndefined();
    });
  });
});
