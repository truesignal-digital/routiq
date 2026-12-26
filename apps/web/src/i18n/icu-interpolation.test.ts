import { afterAll, describe, expect, it } from "vitest";
import { i18n } from "./index.js";

const locales = [
  ["en", "3 entries", "+2 to approve in other branches"],
  ["fr", "3 écritures", "+2 à approuver dans d'autres agences"],
] as const;

afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

describe("ICU interpolation", () => {
  it("writes kilometres with the spaces money has", async () => {
    await i18n.changeLanguage("en");
    expect(i18n.t("activities.record.soFar.distanceValue", { km: 186_112 })).toBe("186\u00a0112 km");
    expect(i18n.t("activities.record.soFar.distanceValue", { km: 1_186_112 })).toBe("1\u00a0186\u00a0112 km");
    await i18n.changeLanguage("fr");
    expect(i18n.t("activities.record.soFar.distanceValue", { km: 186_112 })).toMatch(/^186\s112\s?km$/);
  });

  it("renders finance.periods.entryCount with count=3", async () => {
    for (const [locale, expected] of locales) {
      await i18n.changeLanguage(locale);
      const output = i18n.t("finance.periods.entryCount", { count: 3 });

      expect(output).toBe(expected);
      expect(output).not.toContain("{{");
      expect(output).not.toContain("}}");
    }
  });

  it("renders finance.approvals.outsideBranch with count=2", async () => {
    for (const [locale, , expected] of locales) {
      await i18n.changeLanguage(locale);
      const output = i18n.t("finance.approvals.outsideBranch", { count: 2 });

      expect(output).toBe(expected);
      expect(output).not.toContain("{{");
      expect(output).not.toContain("}}");
    }
  });
});
