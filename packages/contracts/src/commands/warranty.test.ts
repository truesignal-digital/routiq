import { describe, expect, it } from "vitest";
import { endWarrantyPayload, recordWarrantyPayload, WARRANTY_KM_MAX } from "./warranty.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const warranty = {
  warrantyId: id(1),
  assetId: id(2),
  startDate: "2026-01-01",
  endDate: "2027-12-31",
  supplierId: id(3),
};
const accepts = (payload: unknown) => recordWarrantyPayload.safeParse(payload).success;

describe("record-warranty.v1", () => {
  it("takes dates and a supplier, with or without a km limit and a note", () => {
    expect(accepts(warranty)).toBe(true);
    expect(accepts({ ...warranty, kmLimit: 100_000, note: "Moteur", supersedesWarrantyId: id(4) })).toBe(true);
  });

  it("may start and end on the same day, never end before it starts", () => {
    expect(accepts({ ...warranty, endDate: "2026-01-01" })).toBe(true);
    expect(accepts({ ...warranty, endDate: "2025-12-31" })).toBe(false);
  });

  it("refuses a km limit of zero, a part of a kilometre, or beyond the ceiling", () => {
    for (const kmLimit of [0, 10.5, WARRANTY_KM_MAX + 1]) expect(accepts({ ...warranty, kmLimit })).toBe(false);
  });

  it("needs a supplier", () => {
    const { supplierId: _, ...without } = warranty;
    expect(accepts(without)).toBe(false);
  });
});

describe("end-warranty.v1", () => {
  const end = { warrantyId: id(5), assetId: id(2), endsWarrantyId: id(1), reason: "Refusée par le garage" };
  it("needs a reason that says something", () => {
    expect(endWarrantyPayload.safeParse(end).success).toBe(true);
    expect(endWarrantyPayload.safeParse({ ...end, reason: "  " }).success).toBe(false);
  });
});
