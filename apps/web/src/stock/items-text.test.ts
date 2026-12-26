import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { i18n } from "../i18n/index.js";
import { linesText } from "./items-text.js";

const OIL = { item: { name: "Engine oil", unit: "LITRE" }, quantity: 40 };
const BULB = { item: { name: "Bulb", unit: "PIECE" }, quantity: 6 };
const PADS = { item: { name: "Brake pads", unit: "SET" }, quantity: 2 };
const said = (...lines: (typeof OIL)[]) => linesText(i18n.t, lines, (line) => line.quantity);

describe("how much of several items", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));

  it("counts items, never litres with pieces", () => {
    expect(said(OIL, BULB)).toBe("2 items");
  });

  it("says one item in its own unit", () => {
    expect(said(PADS)).toBe("Brake pads, 2 sets");
    expect(said(PADS, { ...PADS, quantity: 1 })).toBe("Brake pads, 3 sets");
    expect(said(PADS, { ...BULB, quantity: 0 })).toBe("Brake pads, 2 sets");
  });
});
