import { describe, expect, it } from "vitest";
import en from "./locales/en.json";
import fr from "./locales/fr.json";

/**
 * #776: a rejected work order reads one word everywhere. The command is
 * `reject-work-order`, the status is REJECTED and the glossary says "rejects",
 * so the block on the sheet, the vehicle tab, the grounded sentence and the
 * history say "Rejected" / "Rejeté" too, never "Refused" / "Refusé".
 */
function rejectionStrings(catalog: typeof en | typeof fr): string[] {
  return [
    catalog.maintenance.refusal.title,
    catalog.maintenance.refusal.by,
    catalog.maintenance.refusal.at,
    catalog.maintenance.actions.rejectHint,
    catalog.vehicle.maintenance.refusedOn,
    catalog.vehicle.status.grounded.repairRefused,
    catalog.vehicle.history.event["work_order-rejected"],
  ];
}

describe("rejected work order words (#776)", () => {
  for (const [locale, catalog, word] of [
    ["en", en, /reject/i],
    ["fr", fr, /rejet/i],
  ] as const) {
    it(`${locale} says the status word, never refused`, () => {
      expect(catalog.maintenance.workOrders.status.REJECTED).toMatch(word);
      for (const text of rejectionStrings(catalog)) {
        expect(text).toMatch(word);
        expect(text).not.toMatch(/refus/i);
      }
    });
  }
});
