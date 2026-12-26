import { describe, expect, it } from "vitest";
import { recordExpenseCommand, recordExpenseV1Command, recordExpenseV2Command } from "./record-financial-entry.js";
import {
  registerSupplierPayload,
  registerSupplierV2Payload,
  updateSupplierPayload,
  updateSupplierV2Payload,
} from "./suppliers.js";

const supplierId = "0193a0b4-58c1-7d3e-9a41-2f6e8b0c1d22";

describe("register-supplier v1", () => {
  it("trims the name and accepts a kind from the list", () => {
    const parsed = registerSupplierPayload.parse({
      supplierId,
      displayName: "  Garage Central  ",
      kind: "GARAGE",
    });
    expect(parsed.displayName).toBe("Garage Central");
  });

  it("refuses a blank name, an unknown kind and an unknown field", () => {
    expect(registerSupplierPayload.safeParse({ supplierId, displayName: "   ", kind: "GARAGE" }).success).toBe(false);
    expect(registerSupplierPayload.safeParse({ supplierId, displayName: "Total", kind: "BANK" }).success).toBe(false);
    expect(
      registerSupplierPayload.safeParse({ supplierId, displayName: "Total", kind: "FUEL_STATION", branchId: supplierId })
        .success,
    ).toBe(false);
  });
});

describe("update-supplier v1", () => {
  it("needs at least one change", () => {
    expect(updateSupplierPayload.safeParse({ supplierId }).success).toBe(false);
    expect(updateSupplierPayload.safeParse({ supplierId, active: false }).success).toBe(true);
  });

  it("clears the phone with null", () => {
    expect(updateSupplierPayload.parse({ supplierId, phone: null }).phone).toBeNull();
  });
});

describe("register-supplier v2", () => {
  const base = { supplierId, displayName: "Pneus Akwa" };

  it("takes a type by its code or by new words, and no contact detail is required", () => {
    expect(registerSupplierV2Payload.safeParse({ ...base, type: { code: "GARAGE" } }).success).toBe(true);
    expect(registerSupplierV2Payload.parse({ ...base, type: { label: "  Vendeur de pneus " } }).type).toEqual({
      label: "Vendeur de pneus",
    });
    expect(registerSupplierV2Payload.safeParse(base).success).toBe(false);
    expect(registerSupplierV2Payload.safeParse({ ...base, type: { code: "GARAGE", label: "Garage" } }).success).toBe(false);
  });

  it("checks the email's shape only when there is one", () => {
    const withEmail = (email: string) => ({ ...base, type: { code: "GARAGE" }, email });
    expect(registerSupplierV2Payload.parse(withEmail(" contact@pneus.cm ")).email).toBe("contact@pneus.cm");
    expect(registerSupplierV2Payload.safeParse(withEmail("contact")).success).toBe(false);
  });
});

describe("update-supplier v2", () => {
  it("needs at least one change, and clears a contact field with null", () => {
    expect(updateSupplierV2Payload.safeParse({ supplierId }).success).toBe(false);
    expect(updateSupplierV2Payload.parse({ supplierId, town: null }).town).toBeNull();
  });
});

describe("record-expense versions", () => {
  const envelope = {
    commandId: "0193a0b4-58c1-7d3e-9a41-2f6e8b0c1d23",
    idempotencyKey: "device1-fuel-0001",
    origin: "HUMAN_UI",
  };
  const payload = {
    entryId: "0193a0b4-58c1-7d3e-9a41-2f6e8b0c1d24",
    branchCode: "DLA",
    categoryCode: "FUEL",
    economicDate: "2026-12-14",
    amountMinor: 25000,
    paymentMethod: "CASH",
    postings: [{ amountMinor: 25000 }],
  };

  it("v2 carries a supplier", () => {
    const parsed = recordExpenseV2Command.parse({
      name: "record-expense",
      version: 2,
      envelope,
      payload: { ...payload, supplierId },
    });
    expect(parsed.payload.supplierId).toBe(supplierId);
  });

  it("v1 stays as shipped and drops a supplier it never knew", () => {
    const parsed = recordExpenseV1Command.parse({
      name: "record-expense",
      version: 1,
      envelope,
      payload: { ...payload, supplierId },
    });
    expect("supplierId" in parsed.payload).toBe(false);
  });
});
