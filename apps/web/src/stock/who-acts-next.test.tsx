// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InventoryItemDetail, NextStepResponse } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { PurchaseOrderDecisionForm } from "../purchasing/PurchaseOrderDecisionForm.js";
import { PurchaseOrderForm } from "../purchasing/PurchaseOrderForm.js";
import { committed, fakeClient } from "../test/form-harness.js";
import { purchaseOrder } from "../test/purchase-order.js";
import { transferOrder } from "../test/transfer-order.js";
import { CountStockForm } from "./CountStockForm.js";
import { ReceivePartsForm } from "./ReceivePartsForm.js";
import { TransferDecisionForm } from "./TransferDecisionForm.js";
import { TransferDispatchForm } from "./TransferDispatchForm.js";
import { TransferOrderForm } from "./TransferOrderForm.js";

const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const identity = { username: "herve", workspaceSlug: "who-acts-next" };
const me: MeContext = {
  workspaceId: "11111111-1111-4111-8111-111111111119",
  principalId: "22222222-2222-4222-8222-222222222222",
  principalType: "HUMAN",
  membershipId: "33333333-3333-4333-8333-333333333333",
  role: "TECHNICIAN",
  branchScope: "ALL",
  enabledModules: ["CORE", "ASSETS", "FINANCE", "INVENTORY", "PURCHASING"],
  enabledPresets: ["TRUCKING"],
  timezone: "Africa/Douala",
  displayName: "Hervé Nkoulou",
  workspaceName: "Sotrafret",
};
const item: InventoryItemDetail = {
  id: ITEM_ID,
  name: "Filtre à huile",
  unit: "PIECE",
  category: null,
  minimumQuantity: null,
  active: true,
  rowVersion: 1,
  onHand: [
    {
      locationId: "44444444-4444-4444-8444-444444444444",
      locationName: "Magasin principal",
      branchId: "55555555-5555-4555-8555-555555555555",
      branchCode: "DLA",
      quantity: 9,
    },
  ],
};
const boris = { name: "Boris T.", role: "ADMIN", isYou: false } as const;
const herve = { name: "Hervé N.", role: "TECHNICIAN", isYou: false } as const;
const decides: NextStepResponse = { steps: [{ kind: "DECIDE_STOCK_COUNT", people: [boris], others: 0 }] };
const nobodyWaits: NextStepResponse = { steps: [] };

/** What the server says comes next, from the question the form asked. */
let answer: (asked: URLSearchParams) => NextStepResponse;
const asked: URLSearchParams[] = [];

beforeEach(async () => {
  asked.length = 0;
  await i18n.changeLanguage("en");
  sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
  vi.stubGlobal("fetch", async (input: string) => {
    const { pathname, searchParams } = new URL(input, "http://test");
    switch (pathname) {
      case "/v1/next-step":
        asked.push(searchParams);
        return Response.json(answer(searchParams));
      case `/v1/inventory-items/${ITEM_ID}`:
        return Response.json(item);
      case "/v1/inventory-items":
        return Response.json({ items: [item], nextCursor: null });
      case "/v1/transfer-orders/availability":
        return Response.json({ available: 25 });
      case "/v1/reference/asset-registration":
        return Response.json({ assetClasses: [], branches: [{ id: "b1", code: "DLA", name: "Douala" }] });
      case "/v1/purchase-orders/last-prices":
        return Response.json({ items: [], nextCursor: null });
      case "/v1/suppliers":
        return Response.json({
          items: [
            {
              id: "44444444-4444-4444-8444-444444444444",
              displayName: "Garage Akwa",
              kind: "PARTS_SELLER",
              phone: null,
              active: true,
              rowVersion: 1,
            },
          ],
          nextCursor: null,
        });
      default:
        return new Response("{}", { status: 404 });
    }
  });
});

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStore.logout(identity);
  await i18n.changeLanguage("fr-CM");
});

/** A page with the form open, closed when the form asks to be. */
function open(form: (dismiss: () => void) => ReactNode): UserEvent {
  function Page() {
    const [shown, setShown] = useState(true);
    return shown ? form(() => setShown(false)) : null;
  }
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeCtx.Provider value={me}>
        <Page />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const line = () => document.querySelector("[data-slot=next-step]")?.textContent;
const press = (user: UserEvent, name: string) => user.click(screen.getByRole("button", { name }));

async function pickItem(user: UserEvent) {
  await user.type(screen.getByRole("combobox", { name: /^Item/ }), "Fil");
  await user.click(await screen.findByRole("option", { name: /Filtre à huile/ }));
}

describe("a count", () => {
  const count = (onHand: string) => {
    const client = fakeClient(committed(onHand === "9" ? { recordStatus: "APPROVED" } : {}));
    const user = open((dismiss) => (
      <CountStockForm part={item} branchCode="DLA" client={client} onDismiss={dismiss} />
    ));
    return { user, client, type: () => user.type(screen.getByLabelText(/^Counted on the shelf/), onHand) };
  };
  beforeEach(() => {
    answer = (query) => (query.get("countMatches") === "true" ? nobodyWaits : decides);
  });

  it("that matches the system waits for nobody, before and after", async () => {
    const { user, type } = count("9");
    await type();
    await waitFor(() => expect(line()).toBe("Nobody has to approve it."));
    await press(user, "Save the count");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("that differs names who approves it", async () => {
    const { type } = count("7");
    await type();
    await waitFor(() => expect(line()).toBe("Boris T. (Administrator) has to approve it."));
    expect(asked.at(-1)?.get("branchCode")).toBe("DLA");
  });
});

it("a purchase order asks with its total, and opens only once its confirmation is closed", async () => {
  answer = () => decides;
  const onDone = vi.fn();
  const user = open((dismiss) => <PurchaseOrderForm client={fakeClient()} onDone={onDone} onDismiss={dismiss} />);
  await user.click(await screen.findByRole("combobox", { name: /^Supplier/ }));
  await user.click(await screen.findByRole("option", { name: /Garage Akwa/ }));
  await pickItem(user);
  await user.type(screen.getByLabelText("Quantity"), "10");
  await user.type(screen.getByLabelText(/^Unit price/), "5000");
  await waitFor(() => expect(asked.at(-1)?.get("amountMinor")).toBe("50000"));
  await waitFor(() => expect(line()).toBe("Boris T. (Administrator) has to approve it."));

  await press(user, "Send for approval");
  expect(await screen.findByText("Purchase order sent for approval")).toBeTruthy();
  expect(screen.getByText("Boris T. (Administrator) has to approve it.")).toBeTruthy();
  expect(onDone).not.toHaveBeenCalled();
  await user.click(screen.getAllByRole("button", { name: "Close" }).at(-1)!);
  await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
});

it("a transfer order asks the branch it leaves, and opens only once its confirmation is closed", async () => {
  answer = () => decides;
  const onDone = vi.fn();
  const branches = [
    { code: "DLA", name: "Douala", held: true },
    { code: "YDE", name: "Yaoundé", held: true },
  ];
  const user = open((dismiss) => (
    <TransferOrderForm branches={branches} client={fakeClient()} onDone={onDone} onDismiss={dismiss} />
  ));
  expect(line()).toBeUndefined();
  const from = within(screen.getByRole("group", { name: /^From/ }));
  await user.click(await from.findByRole("radio", { name: "Douala" }));
  await pickItem(user);
  await user.type(screen.getByLabelText("Quantity"), "10");
  await waitFor(() => expect(line()).toBe("Boris T. (Administrator) has to approve it."));
  expect(asked.at(-1)?.get("branchCode")).toBe("DLA");

  await press(user, "Send for approval");
  expect(await screen.findByText("Transfer order sent for approval")).toBeTruthy();
  expect(onDone).not.toHaveBeenCalled();
  await user.click(screen.getAllByRole("button", { name: "Close" }).at(-1)!);
  await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
});

it("receiving bought items says who approves their invoice, asked as an expense for stock", async () => {
  answer = () => ({ steps: [{ kind: "DECIDE_ENTRY", people: [boris], others: 0 }] });
  const user = open((dismiss) => (
    <ReceivePartsForm
      part={{ id: ITEM_ID, name: item.name, unit: item.unit }}
      branchCode="DLA"
      client={fakeClient()}
      onDismiss={dismiss}
    />
  ));
  expect(asked).toHaveLength(0);
  await user.type(screen.getByLabelText("Quantity"), "10");
  await user.type(screen.getByLabelText("Unit price"), "50000");
  await waitFor(() => expect(line()).toContain("Boris T. (Administrator)"));
  expect(Object.fromEntries(asked.at(-1)!)).toMatchObject({
    after: "record-expense",
    amountMinor: "500000",
    branchCode: "DLA",
    categoryCode: "STOCK_PURCHASE",
  });
});

it("approving a purchase order says who receives the delivery", async () => {
  answer = () => ({ steps: [{ kind: "RECEIVE_PURCHASE_ORDER", people: [herve], others: 0 }] });
  open((dismiss) => (
    <PurchaseOrderDecisionForm order={purchaseOrder()} decision="approve" client={fakeClient()} onDismiss={dismiss} />
  ));
  await waitFor(() => expect(line()).toBe("Hervé N. (Technician) records what the supplier delivers."));
  expect(asked.at(-1)?.get("after")).toBe("approve-purchase-order");
});

it("approving a transfer says who sends it, and sending it says who confirms the arrival", async () => {
  answer = (query) => ({
    steps: [
      {
        kind: query.get("after") === "dispatch-transfer" ? "RECEIVE_TRANSFER" : "SEND_TRANSFER",
        people: [herve],
        others: 0,
      },
    ],
  });
  open((dismiss) => (
    <TransferDecisionForm transfer={transferOrder()} decision="approve" client={fakeClient()} onDismiss={dismiss} />
  ));
  await waitFor(() => expect(line()).toBe("Hervé N. (Technician) sends the items next."));
  expect(asked.at(-1)?.get("branchCode")).toBe(transferOrder().source.branch.code);
  cleanup();

  const user = open((dismiss) => (
    <TransferDispatchForm transfer={transferOrder({ status: "APPROVED" })} client={fakeClient()} onDismiss={dismiss} />
  ));
  await waitFor(() => expect(line()).toBe("Hervé N. (Technician) counts what arrives and confirms it."));
  expect(asked.at(-1)?.get("branchCode")).toBe(transferOrder().destination.branch.code);
  await press(user, i18n.t("commands.dispatch-transfer.submit"));
  expect(await screen.findByText("Transfer dispatched to Yaoundé: 14 units.")).toBeTruthy();
});
