import { describe, expect, it } from "vitest";
import { importResponse, importRowsQuery } from "./imports.js";

describe("import reads", () => {
  it("takes a cursor of sheet and line only", () => {
    expect(importRowsQuery.safeParse({ cursor: "0.51", state: "TO_FIX" }).success).toBe(true);
    expect(importRowsQuery.safeParse({ cursor: "51" }).success).toBe(false);
  });

  it("knows no import that was put away", () => {
    expect(importResponse.shape.status.safeParse("DISCARDED").success).toBe(false);
  });
});
