import { describe, expect, it } from "vitest";
import {
  createInventoryItemCommand,
  inventoryItemNameKey,
  updateInventoryItemCommand,
} from "./inventory-item.js";

const envelope = {
  commandId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  idempotencyKey: "inventory-item-command",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
};

const create = {
  name: "create-inventory-item",
  version: 1,
  envelope,
  payload: {
    id: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    name: "  Filtre à huile ",
    unit: "PIECE",
  },
};

const update = {
  name: "update-inventory-item",
  version: 1,
  envelope: { ...envelope, expectedVersion: 1 },
  payload: {
    itemId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    name: "Filtre à huile Kerax",
    unit: "PIECE",
    categoryCode: null,
    minimumQuantity: null,
    active: false,
  },
};

describe("createInventoryItemCommand", () => {
  it("accepts a part with a name and a unit, and trims the name", () => {
    expect(createInventoryItemCommand.parse(create).payload.name).toBe("Filtre à huile");
  });

  it("accepts a category and a minimum", () => {
    const parsed = createInventoryItemCommand.parse({
      ...create,
      payload: { ...create.payload, categoryCode: "FILTERS", minimumQuantity: 4 },
    });
    expect(parsed.payload.minimumQuantity).toBe(4);
  });

  it.each([
    ["an empty name", { name: "   " }],
    ["a name over 120 characters", { name: "x".repeat(121) }],
    ["an unknown unit", { unit: "GALLON" }],
    ["a fraction as minimum", { minimumQuantity: 1.5 }],
    ["a negative minimum", { minimumQuantity: -1 }],
    ["a field the command does not know", { brand: "Bosch" }],
  ])("refuses %s", (_what, change) => {
    expect(createInventoryItemCommand.safeParse({ ...create, payload: { ...create.payload, ...change } }).success).toBe(false);
  });
});

describe("updateInventoryItemCommand", () => {
  it("accepts the whole editable state, with nulls clearing category and minimum", () => {
    expect(updateInventoryItemCommand.parse(update).payload.active).toBe(false);
  });

  it("refuses a partial edit", () => {
    const { active: _active, ...partial } = update.payload;
    expect(updateInventoryItemCommand.safeParse({ ...update, payload: partial }).success).toBe(false);
  });
});

describe("inventoryItemNameKey", () => {
  it("makes names that differ by case, accents and spaces one name", () => {
    expect(inventoryItemNameKey("  Filtre à  HUILE ")).toBe("filtre a huile");
    expect(inventoryItemNameKey("Filtre a huile")).toBe(inventoryItemNameKey("Filtre à huile"));
    expect(inventoryItemNameKey("Câble d'Embrayage")).toBe("cable d'embrayage");
  });

  it("keeps names that differ by letters apart", () => {
    expect(inventoryItemNameKey("Filtre à air")).not.toBe(inventoryItemNameKey("Filtre à huile"));
  });
});
