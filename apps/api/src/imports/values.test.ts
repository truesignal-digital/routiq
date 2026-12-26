import { describe, expect, it } from "vitest";
import { parseSignedAmount } from "./values.js";

const text = (written: string) => parseSignedAmount({ kind: "text", text: written });

describe("an amount that may be below zero", () => {
  it.each([
    ["-45 000", -45_000],
    ["(45 000)", -45_000],
    ["(45 000 F CFA)", -45_000],
    ["45 000 FCFA", 45_000],
    ["0", 0],
  ])("reads %s", (written, value) => {
    expect(text(written)).toMatchObject({ ok: true, value });
  });

  it("reads a number Excel stored below zero", () => {
    expect(parseSignedAmount({ kind: "number", number: -1500 })).toMatchObject({ ok: true, value: -1500 });
  });

  it("still refuses what is no amount", () => {
    expect(text("-voir reçu")).toMatchObject({ ok: false });
  });
});
