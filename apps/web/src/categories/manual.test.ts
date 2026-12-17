import { describe, expect, it } from "vitest";
import { manualCategories } from "./manual.js";

describe("manualCategories (#758)", () => {
  const list = [{ code: "FUEL" }, { code: "STOCK_PURCHASE" }, { code: "PARTS" }, { code: "STOCK_ADJUSTMENT" }];

  it("leaves out the categories only Stock books (#759 adds count differences)", () => {
    expect(manualCategories(list).map((category) => category.code)).toEqual(["FUEL", "PARTS"]);
  });

  it("keeps it for an entry that already has it", () => {
    expect(manualCategories(list, "STOCK_PURCHASE").map((category) => category.code)).toEqual(["FUEL", "STOCK_PURCHASE", "PARTS"]);
    expect(manualCategories(list, "STOCK_ADJUSTMENT").map((category) => category.code)).toEqual(["FUEL", "PARTS", "STOCK_ADJUSTMENT"]);
  });
});
