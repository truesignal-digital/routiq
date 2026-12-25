import type { InventoryUnit } from "@routiq/contracts";
import { and, eq } from "drizzle-orm";
import type { AuthContext } from "../src/auth/types.js";
import { authDb } from "../src/db/client.js";
import * as schema from "../src/db/schema.js";
import { changeEntitlement } from "./entitlement.js";
import type { demoKit } from "./seed-demo-kit.js";

interface StockStory {
  slug: string;
  workspaceId: string;
  kit: ReturnType<typeof demoKit>;
  people: Record<"emilienne" | "boris" | "herve" | "nadege" | "amadou", AuthContext>;
  /** The trailer the parts go to. The two trucks each keep the one repair the testing guide describes. */
  trailerId: string;
  /** The story's date `offset` days from its first day, and a Cameroon time on it. */
  day: (offset: number) => string;
  at: (offset: number, time: string) => string;
}

interface Part {
  key: string;
  name: string;
  unit: InventoryUnit;
  minimum: number;
  price: number;
  /** On the shelf when the company started using Stock. */
  douala?: number;
  yaounde?: number;
}

const DOUALA = "DLA";
const YAOUNDE = "YDE";

const PARTS: readonly Part[] = [
  { key: "oil-filter", name: "Filtre à huile", unit: "PIECE", minimum: 6, price: 8_500, douala: 12, yaounde: 3 },
  { key: "fuel-filter", name: "Filtre à gazole", unit: "PIECE", minimum: 6, price: 9_000, douala: 5, yaounde: 2 },
  { key: "air-filter", name: "Filtre à air", unit: "PIECE", minimum: 2, price: 28_000, douala: 4, yaounde: 1 },
  { key: "engine-oil", name: "Huile moteur 15W-40", unit: "LITRE", minimum: 60, price: 2_800, douala: 80, yaounde: 20 },
  { key: "coolant", name: "Liquide de refroidissement", unit: "LITRE", minimum: 20, price: 1_800, douala: 40, yaounde: 10 },
  { key: "brake-fluid", name: "Liquide de frein DOT 4", unit: "LITRE", minimum: 4, price: 5_500, douala: 8 },
  { key: "grease", name: "Graisse multi-usage", unit: "KG", minimum: 5, price: 4_200, douala: 15 },
  { key: "brake-pads", name: "Plaquettes de frein, jeu d'essieu", unit: "SET", minimum: 4, price: 68_000, douala: 3 },
  { key: "brake-hose", name: "Flexible de frein à air", unit: "PIECE", minimum: 2, price: 17_500, douala: 4 },
  { key: "tire", name: "Pneu 315/80 R22.5", unit: "PIECE", minimum: 6, price: 215_000, douala: 6, yaounde: 2 },
  { key: "alternator-belt", name: "Courroie d'alternateur", unit: "PIECE", minimum: 2, price: 14_000, douala: 3 },
  { key: "battery", name: "Batterie 12 V 180 Ah", unit: "PIECE", minimum: 1, price: 145_000, douala: 2 },
  { key: "headlight-bulb", name: "Ampoule H7 24 V", unit: "PIECE", minimum: 10, price: 2_500, douala: 8, yaounde: 4 },
  { key: "tail-light-bulb", name: "Ampoule de feu arrière 24 V", unit: "PIECE", minimum: 10, price: 900, douala: 24, yaounde: 6 },
  { key: "wiper-blades", name: "Balais d'essuie-glace", unit: "PAIR", minimum: 2, price: 11_000 },
];

const SUPPLIERS = {
  akwa: { name: "Auto Pièces Akwa", kind: "PARTS_SELLER", phone: "+237 233 42 18 07" },
  ndokoti: { name: "Pneus et Freins Ndokoti", kind: "PARTS_SELLER", phone: "+237 233 37 60 52" },
  bonaberi: { name: "Lubrifiants Bonabéri", kind: "PARTS_SELLER", phone: "+237 233 39 04 71" },
} as const;

/**
 * The company's two stores: what was on the shelf at go-live, what suppliers
 * brought, what two repairs of the trailer took, a count, an order half
 * delivered and a transfer on the road. Every step is a command by the person
 * who would run it, so quantities, values, Money and history agree because the
 * app computed them.
 */
export async function seedStock({ slug, workspaceId, kit, people, trailerId, day, at }: StockStory): Promise<void> {
  const { emilienne, boris, herve, nadege, amadou } = people;
  const { runCommand } = kit;
  const item = (key: string) => kit.id(`item:${key}`);
  const supplier = (key: keyof typeof SUPPLIERS) => kit.id(`supplier:${key}`);

  const existing = await authDb
    .select({ id: schema.inventoryItems.id })
    .from(schema.inventoryItems)
    .where(eq(schema.inventoryItems.workspaceId, workspaceId));
  const started = existing.some((row) => row.id === item(PARTS[0]!.key));
  if (existing.length > 0 && !started) {
    console.warn(`${slug} already keeps its own stock: the demo's stock is not added to it (--reset gives it).`);
    return;
  }
  // Only the first time: a module the vendor turns off later stays off.
  if (!started) {
    const modules = await authDb
      .select({ code: schema.workspaceModules.moduleCode, enabled: schema.workspaceModules.enabled })
      .from(schema.workspaceModules)
      .where(eq(schema.workspaceModules.workspaceId, workspaceId));
    for (const code of ["INVENTORY", "PURCHASING"] as const) {
      if (modules.some((module) => module.code === code && module.enabled)) continue;
      await changeEntitlement(slug, { kind: "module", code, enabled: true });
    }
  }

  for (const part of PARTS) {
    await runCommand(boris, `create-inventory-item:${part.key}`, {
      id: item(part.key),
      name: part.name,
      unit: part.unit,
      minimumQuantity: part.minimum,
    });
  }
  for (const [key, { name, kind, phone }] of Object.entries(SUPPLIERS)) {
    await runCommand(boris, `register-supplier:${key}`, {
      supplierId: kit.id(`supplier:${key}`),
      displayName: name,
      kind,
      phone,
    });
  }

  const open = async (by: AuthContext, part: Part, branch: string, quantity: number | undefined) => {
    if (quantity === undefined) return;
    const operation = `record-opening-stock:${branch}:${part.key}`;
    await runCommand(
      by,
      operation,
      {
        movementId: kit.id(`movement:${operation}`),
        itemId: item(part.key),
        branchCode: branch,
        quantity,
        unitPriceMinor: part.price,
        economicDate: day(-45),
      },
      { clientOccurredAt: at(-45, "09:00") },
    );
  };
  for (const part of PARTS) await open(boris, part, DOUALA, part.douala);
  for (const part of PARTS) await open(amadou, part, YAOUNDE, part.yaounde);

  /** One supplier invoice; above the recording limit Nadège approves it, as she would any other. */
  const receive = async (
    by: AuthContext,
    key: string,
    offset: number,
    from: keyof typeof SUPPLIERS,
    quantity: number,
    unitPriceMinor: number,
    payment: { paymentMethod: "BANK" | "MOMO" | "OM"; paymentReference: string },
  ) => {
    const entryId = kit.id(`entry:receive-stock:${key}`);
    const received = await runCommand(
      by,
      `receive-stock:${key}`,
      {
        movementId: kit.id(`movement:receive-stock:${key}`),
        entryId,
        itemId: item(key),
        supplierId: supplier(from),
        branchCode: DOUALA,
        quantity,
        unitPriceMinor,
        economicDate: day(offset),
        ...payment,
      },
      { version: 2, clientOccurredAt: at(offset, "10:30") },
    );
    if (received?.children?.some((child) => child.status === "SUBMITTED")) {
      await runCommand(
        nadege,
        `approve-entry:receive-stock:${key}`,
        { entryId, note: "Matches the supplier invoice" },
        { expectedVersion: 1, clientOccurredAt: at(offset, "16:00") },
      );
    }
  };

  const issue = async (key: string, offset: number, quantity: number, to: { workOrderId: string } | { assetId: string }) => {
    await runCommand(
      herve,
      `issue-stock:${key}`,
      {
        movementId: kit.id(`movement:issue-stock:${key}`),
        entryId: kit.id(`entry:issue-stock:${key}`),
        itemId: item(key),
        quantity,
        economicDate: day(offset),
        ...to,
      },
      { clientOccurredAt: at(offset, "11:15") },
    );
  };

  const brakes = kit.id("work-order:TR001:brakes");
  await runCommand(
    herve,
    "create-work-order:TR001:brakes",
    {
      workOrderId: brakes,
      assetId: trailerId,
      description: "Trailer rear axle: new brake pads and air hose",
      expectedCostMinor: 90_000,
    },
    { clientOccurredAt: at(-36, "08:20") },
  );
  await issue("brake-pads", -35, 1, { workOrderId: brakes });
  await issue("brake-hose", -35, 1, { workOrderId: brakes });
  await runCommand(
    herve,
    "complete-work-order:TR001:brakes",
    { workOrderId: brakes, costOutcome: "LINES", summary: "Pads and hose replaced, brakes tested" },
    {
      version: 2,
      expectedVersion: await kit.workOrderRowVersion(brakes),
      clientOccurredAt: at(-34, "16:40"),
    },
  );

  await receive(herve, "headlight-bulb", -28, "akwa", 20, 2_600, {
    paymentMethod: "OM",
    paymentReference: "OM-4H8P1K6",
  });
  await receive(boris, "engine-oil", -24, "bonaberi", 100, 2_950, {
    paymentMethod: "BANK",
    paymentReference: "TRF-NGWA-HUILE-01",
  });
  await receive(herve, "fuel-filter", -20, "akwa", 10, 9_300, {
    paymentMethod: "MOMO",
    paymentReference: "MOMO-59310284",
  });

  const tires = kit.id("work-order:TR001:tires");
  const tiresOrder = await runCommand(
    herve,
    "create-work-order:TR001:tires",
    {
      workOrderId: tires,
      assetId: trailerId,
      description: "Trailer: two new rear tires and tail lights",
      expectedCostMinor: 435_000,
    },
    { clientOccurredAt: at(-14, "09:05") },
  );
  if (tiresOrder?.recordStatus === "SUBMITTED") {
    await runCommand(
      boris,
      "approve-work-order:TR001:tires",
      { workOrderId: tires, note: "Take the tires from the Douala store" },
      { expectedVersion: await kit.workOrderRowVersion(tires), clientOccurredAt: at(-14, "14:30") },
    );
  }
  await issue("tire", -13, 2, { workOrderId: tires });
  await issue("tail-light-bulb", -13, 2, { workOrderId: tires });
  await issue("grease", -9, 2, { assetId: trailerId });

  const orderId = kit.id("purchase-order:tires-and-brakes");
  const revisionId = kit.id("purchase-order:tires-and-brakes:revision-1");
  const orderLine = (key: string) => kit.id(`purchase-order:tires-and-brakes:line:${key}`);
  await runCommand(
    herve,
    "submit-purchase-order:tires-and-brakes",
    {
      orderId,
      revisionId,
      branchCode: DOUALA,
      supplierId: supplier("ndokoti"),
      lines: [
        { lineKey: orderLine("tire"), itemId: item("tire"), quantity: 4, unitPriceMinor: 218_000 },
        { lineKey: orderLine("brake-pads"), itemId: item("brake-pads"), quantity: 4, unitPriceMinor: 69_500 },
      ],
    },
    { clientOccurredAt: at(-10, "10:00") },
  );
  await runCommand(
    emilienne,
    "approve-purchase-order:tires-and-brakes",
    { orderId, revisionId },
    { expectedVersion: await rowVersion(schema.purchaseOrders, workspaceId, orderId), clientOccurredAt: at(-9, "08:45") },
  );
  await runCommand(
    herve,
    "receive-purchase-order:tires-and-brakes",
    {
      orderId,
      receiptId: kit.id("purchase-receipt:tires"),
      entryId: kit.id("entry:receive-purchase-order:tires"),
      economicDate: day(-3),
      deliveryNoteNumber: "BL-2217",
      lines: [
        { lineKey: orderLine("tire"), movementId: kit.id("movement:receive-purchase-order:tire"), quantity: 2 },
      ],
      refusals: [],
    },
    { clientOccurredAt: at(-3, "11:40") },
  );

  const countId = kit.id("stock-count:oil-filter");
  await runCommand(
    herve,
    "count-stock:oil-filter",
    { countId, itemId: item("oil-filter"), branchCode: DOUALA, countedQuantity: 11, reasonCode: "LOST" },
    { clientOccurredAt: at(0, "08:00") },
  );
  await runCommand(
    boris,
    "approve-stock-count:oil-filter",
    {
      countId,
      movementId: kit.id("movement:stock-count:oil-filter"),
      entryId: kit.id("entry:stock-count:oil-filter"),
    },
    { expectedVersion: await rowVersion(schema.stockCounts, workspaceId, countId), clientOccurredAt: at(0, "08:30") },
  );

  const transferId = kit.id("transfer:douala-yaounde");
  const sent = [
    { key: "oil-filter", quantity: 2 },
    { key: "engine-oil", quantity: 40 },
    { key: "headlight-bulb", quantity: 6 },
  ].map(({ key, quantity }) => ({ lineKey: kit.id(`transfer:douala-yaounde:line:${key}`), key, quantity }));
  await runCommand(
    amadou,
    "submit-transfer-order:douala-yaounde",
    {
      transferId,
      sourceBranchCode: DOUALA,
      destinationBranchCode: YAOUNDE,
      lines: sent.map(({ lineKey, key, quantity }) => ({ lineKey, itemId: item(key), quantity })),
    },
    { clientOccurredAt: at(-1, "15:20") },
  );
  await runCommand(
    boris,
    "approve-transfer-order:douala-yaounde",
    { transferId },
    { expectedVersion: await rowVersion(schema.transferOrders, workspaceId, transferId), clientOccurredAt: at(-1, "17:00") },
  );
  await runCommand(
    herve,
    "dispatch-transfer:douala-yaounde",
    {
      transferId,
      economicDate: day(0),
      lines: sent.map(({ lineKey, key, quantity }) => ({
        lineKey,
        movementId: kit.id(`movement:dispatch-transfer:${key}`),
        quantity,
      })),
    },
    { clientOccurredAt: at(0, "09:10") },
  );
}

async function rowVersion(
  table: typeof schema.purchaseOrders | typeof schema.stockCounts | typeof schema.transferOrders,
  workspaceId: string,
  id: string,
): Promise<number> {
  const [row] = await authDb
    .select({ rowVersion: table.rowVersion })
    .from(table)
    .where(and(eq(table.workspaceId, workspaceId), eq(table.id, id)));
  if (!row) throw new Error(`Stock record ${id} is missing`);
  return row.rowVersion;
}
