import { describe, expect, it } from "vitest";
import { manualCategories } from "./manual.js";

describe("manualCategories (#758)", () => {
  const list = [{ code: "FUEL" }, { code: "STOCK_PURCHASE" }, { code: "PARTS" }];

  it("leaves out the category only Stock books", () => {
    expect(manualCategories(list).map((category) => category.code)).toEqual(["FUEL", "PARTS"]);
  });

  it("keeps it for an entry that already has it", () => {
    expect(manualCategories(list, "STOCK_PURCHASE").map((category) => category.code)).toEqual(["FUEL", "STOCK_PURCHASE", "PARTS"]);
  });
});
