// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { expect } from "vitest";
import type { InventoryItem } from "@routiq/contracts";
import { describeCommandForm } from "../test/form-harness.js";
import { CreatePartForm, EditPartForm } from "./PartForms.js";

const ITEM_ID = "11111111-1111-4111-8111-111111111111";

const filter: InventoryItem = {
  id: ITEM_ID,
  name: "Filtre à huile",
  unit: "PIECE",
  category: null,
  minimumQuantity: 4,
  active: true,
  rowVersion: 2,
};

describeCommandForm("CreatePartForm", {
  command: "create-inventory-item",
  render: ({ client, onDismiss }) => <CreatePartForm client={client} onDismiss={onDismiss} />,
  opened: () => {
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("");
    expect(screen.getByText("Piece")).toBeTruthy();
  },
  fill: async (user) => {
    await user.type(screen.getByLabelText("Name"), "  Filtre à huile ");
  },
  payload: { id: expect.stringMatching(/^[0-9a-f-]{36}$/), name: "Filtre à huile", unit: "PIECE" },
  refusal: "INVENTORY_ITEM_NAME_TAKEN",
});

describeCommandForm("EditPartForm", {
  command: "update-inventory-item",
  render: ({ client, onDismiss }) => <EditPartForm item={filter} client={client} onDismiss={onDismiss} />,
  opened: () => {
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Filtre à huile");
  },
  empty: async (user) => {
    await user.clear(screen.getByLabelText("Name"));
  },
  fill: async (user) => {
    await user.type(screen.getByLabelText("Name"), " moteur");
  },
  payload: {
    itemId: ITEM_ID,
    name: "Filtre à huile moteur",
    unit: "PIECE",
    categoryCode: null,
    minimumQuantity: 4,
    active: true,
  },
  refusal: "INVENTORY_ITEM_NAME_TAKEN",
});
