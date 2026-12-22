// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { describeCommandForm } from "../test/form-harness.js";
import { TransferOrderForm } from "./TransferOrderForm.js";

const FILTER_ID = "11111111-1111-4111-8111-111111111111";
const uuid = expect.stringMatching(/^[0-9a-f-]{36}$/);
const sessionIdentity = { username: "herve", workspaceSlug: "sotrafret" };

const technician: MeContext = {
  workspaceId: "11111111-1111-4111-8111-111111111119",
  principalId: "22222222-2222-4222-8222-222222222222",
  principalType: "HUMAN",
  membershipId: "33333333-3333-4333-8333-333333333333",
  role: "TECHNICIAN",
  branchScope: "ALL",
  enabledModules: ["CORE", "ASSETS", "FINANCE", "INVENTORY"],
  enabledPresets: ["TRUCKING"],
  timezone: "Africa/Douala",
  displayName: "Hervé Nkoulou",
  workspaceName: "Sotrafret",
};
const items = [
  { id: FILTER_ID, name: "Filtre à huile", unit: "PIECE", category: null, minimumQuantity: null, active: true, rowVersion: 1 },
];
const branches = [
  { id: "b1", code: "DLA", name: "Douala" },
  { id: "b2", code: "YDE", name: "Yaoundé" },
];

beforeEach(() => {
  sessionStore.save({ ...sessionIdentity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const { pathname } = new URL(input, "http://test");
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (pathname === "/v1/inventory-items") return json({ items, nextCursor: null });
      if (pathname === "/v1/reference/asset-registration") return json({ assetClasses: [], branches });
      return new Response("{}", { status: 503 });
    }),
  );
});
afterEach(() => {
  sessionStore.logout(sessionIdentity);
  vi.unstubAllGlobals();
});

const end = (name: "From" | "To", branch: string) =>
  within(screen.getByRole("group", { name: new RegExp(`^${name}`) })).findByRole<HTMLInputElement>("radio", { name: branch });

async function fill(user: UserEvent) {
  await user.click(await end("From", "Douala"));
  // With two branches, the sender names the receiver.
  const receiver = await end("To", "Yaoundé");
  await waitFor(() => expect(receiver.checked).toBe(true));
  await user.type(screen.getByRole("combobox", { name: /^Item/ }), "Fil");
  await user.click(await screen.findByRole("option", { name: /Filtre à huile/ }));
  await user.type(screen.getByLabelText("Quantity"), "10");
}

describeCommandForm("TransferOrderForm", {
  command: "submit-transfer-order",
  render: ({ client, onDismiss }) => (
    <MeCtx.Provider value={technician}>
      <TransferOrderForm client={client} onDismiss={onDismiss} />
    </MeCtx.Provider>
  ),
  opened: () => expect(document.querySelectorAll("[data-slot=transfer-line]")).toHaveLength(1),
  fill,
  payload: {
    transferId: uuid,
    sourceBranchCode: "DLA",
    destinationBranchCode: "YDE",
    lines: [{ lineKey: uuid, itemId: FILTER_ID, quantity: 10 }],
  },
});
