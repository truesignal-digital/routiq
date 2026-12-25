import { and, eq } from "drizzle-orm";
import type { AuthContext } from "../src/auth/types.js";
import { authDb } from "../src/db/client.js";
import * as schema from "../src/db/schema.js";
import type { demoKit } from "./seed-demo-kit.js";

interface PaymentStory {
  kit: ReturnType<typeof demoKit>;
  people: Record<"boris" | "herve" | "nadege", AuthContext>;
  /** The trailer again: the two trucks each keep the one repair the testing guide describes. */
  trailerId: string;
  day: (offset: number) => string;
  at: (offset: number, time: string) => string;
}

/**
 * Three small repairs of the trailer, one for each way money is still to move
 * (ADR-0019): Hervé paid and is owed 35,000; a garage is owed 35,000 and got
 * 20,000; Hervé was given 40,000 for a repair of 35,000 and holds the rest.
 */
export async function seedRepairPayments({ kit, people, trailerId, day, at }: PaymentStory): Promise<void> {
  const { boris, herve, nadege } = people;
  const { runCommand } = kit;
  const garageId = kit.id("supplier:garage-akwa");
  await runCommand(boris, "register-supplier:garage-akwa", {
    supplierId: garageId,
    displayName: "Garage Akwa",
    kind: "GARAGE",
    phone: "+237 233 42 55 19",
  });

  const repair = async (
    key: string,
    offset: number,
    { description, summary, settlement }: { description: string; summary: string; settlement: unknown },
  ) => {
    const workOrderId = kit.id(`work-order:TR001:${key}`);
    await runCommand(
      herve,
      `create-work-order:TR001:${key}`,
      { workOrderId, assetId: trailerId, description, expectedCostMinor: 35_000 },
      { clientOccurredAt: at(offset, "08:30") },
    );
    await runCommand(
      herve,
      `complete-work-order:TR001:${key}`,
      {
        workOrderId,
        costOutcome: "LINES",
        summary,
        costLines: [
          {
            entryId: kit.id(`entry:TR001:${key}`),
            categoryCode: "REPAIRS",
            economicDate: day(offset),
            amountMinor: 35_000,
          },
        ],
        settlement,
      },
      {
        version: 3,
        expectedVersion: await kit.workOrderRowVersion(workOrderId),
        clientOccurredAt: at(offset, "15:20"),
      },
    );
    return kit.id(`entry:TR001:${key}`);
  };

  await repair("rear-light", -7, {
    description: "Trailer: rear light wiring",
    summary: "Rewired the left rear light, tested",
    settlement: { paidBy: "PERSON" },
  });
  const weldingEntryId = await repair("mudguard", -6, {
    description: "Trailer: mudguard bracket welded",
    summary: "Bracket welded at the garage",
    settlement: { paidBy: "NOT_PAID", supplierId: garageId },
  });
  await repair("tarpaulin", -5, {
    description: "Trailer: tarpaulin straps",
    summary: "Four straps replaced",
    settlement: { paidBy: "CASH_DESK", cashGivenMinor: 40_000 },
  });

  const [welding] = await authDb
    .select({ settlementId: schema.financialEntries.settlementId })
    .from(schema.financialEntries)
    .where(
      and(
        eq(schema.financialEntries.workspaceId, herve.workspaceId),
        eq(schema.financialEntries.id, weldingEntryId),
      ),
    );
  await runCommand(
    nadege,
    "record-payment:TR001:mudguard:1",
    {
      paymentId: kit.id("payment:TR001:mudguard:1"),
      settlementId: welding!.settlementId,
      direction: "OUT",
      amountMinor: 20_000,
      currency: "XAF",
      method: "MOMO",
      paidOn: day(-3),
      reference: "MOMO-60418822",
    },
    { clientOccurredAt: at(-3, "10:10") },
  );
}
