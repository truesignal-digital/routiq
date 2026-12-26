// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { StockOpenWorkResponse } from "@routiq/contracts";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { committed, describeCommandForm, fakeClient } from "../test/form-harness.js";
import { stockOpenWorkQueryOptions } from "./useStockOpenWork.js";
import type { PartChoice } from "./PartForms.js";
import { ReceivePartsForm, toReceiveStockPayload } from "./ReceivePartsForm.js";
import { SUPPLIER_TYPES, supplierRow } from "../test/supplier.js";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
  useRouterState: () => undefined,
  Link: ({ to, children }: { to: string; children?: ReactNode }) => <a href={to}>{children}</a>,
}));

const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const filter: PartChoice = { id: ITEM_ID, name: "Filtre à huile", unit: "PIECE" };

const SUPPLIER_ID = "44444444-4444-4444-8444-444444444444";
const sessionIdentity = { username: "moussa", workspaceSlug: "sotrafret" };

const technician: MeContext = {
  workspaceId: "11111111-1111-4111-8111-111111111112",
  principalId: "22222222-2222-4222-8222-222222222222",
  principalType: "HUMAN",
  membershipId: "33333333-3333-4333-8333-333333333333",
  role: "TECHNICIAN",
  branchScope: "ALL",
  enabledModules: ["CORE", "ASSETS", "FINANCE", "INVENTORY"],
  enabledPresets: ["TRUCKING"],
  timezone: "Africa/Douala",
  displayName: "Moussa Bello",
  workspaceName: "Sotrafret",
};

beforeEach(() => {
  sessionStore.save({
    ...sessionIdentity,
    token: "token",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.startsWith("/v1/categories")) return Response.json({ categories: SUPPLIER_TYPES });
      if (!url.startsWith("/v1/suppliers")) return new Response("{}", { status: 503 });
      const q = new URL(url, "http://test").searchParams.get("q") ?? "";
      const items = "Auto Pièces Akwa".startsWith(q)
        ? [supplierRow({ id: SUPPLIER_ID, displayName: "Auto Pièces Akwa", kind: "PARTS_SELLER" })]
        : [];
      return new Response(JSON.stringify({ items, nextCursor: null }), { status: 200 });
    }),
  );
});

afterEach(() => {
  sessionStore.logout(sessionIdentity);
  vi.unstubAllGlobals();
});

async function fill(user: UserEvent) {
  await user.type(screen.getByLabelText("Quantity"), "10");
  await user.type(screen.getByLabelText("Unit price"), "5000");
  await user.click(screen.getByRole("combobox", { name: "Supplier" }));
  await user.click(await screen.findByRole("option", { name: /Auto Pièces Akwa/ }));
}

describeCommandForm("ReceivePartsForm", {
  command: "receive-stock",
  // v2 names the supplier by its id (ADR-0016).
  version: 2,
  render: ({ client, onDismiss }) => (
    <ReceivePartsForm part={filter} branchCode="DLA" client={client} onDismiss={onDismiss} />
  ),
  opened: () => {
    expect((screen.getByLabelText(/^Item/) as HTMLInputElement).value).toBe("Filtre à huile");
    expect((screen.getByLabelText("Quantity") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("combobox", { name: "Supplier" }).textContent).toContain("Choose a supplier");
  },
  fill,
  payload: {
    movementId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    entryId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    itemId: ITEM_ID,
    branchCode: "DLA",
    quantity: 10,
    unitPriceMinor: 5000,
    economicDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    supplierId: SUPPLIER_ID,
    paymentMethod: "CASH",
  },
  refusal: "STOCK_VALUATION_REFUSED",
});

describe("ReceivePartsForm (#757)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  it.each([
    [2, ["PO-0001 · Auto Pièces Akwa", "PO-0002 · Auto Pièces Akwa"], /^2 orders are waiting/],
    [4, ["Purchase orders"], /^4 orders are waiting/],
  ])("points %i orders waiting for their delivery to where they are received", (count, links, words) => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    const orders = Array.from({ length: count }, (_, index) => ({
      step: "RECEIVE_ORDER",
      canAct: true,
      id: `order-${index + 1}`,
      number: index + 1,
      order: { supplierName: "Auto Pièces Akwa" },
    }));
    queryClient.setQueryData(stockOpenWorkQueryOptions(sessionIdentity.workspaceSlug, {}).queryKey, {
      asOf: "2026-12-24T08:00:00.000Z",
      kinds: ["PURCHASE_ORDER"],
      complete: true,
      items: [...orders, { ...orders[0], id: "other", number: 9, canAct: false }],
    } as unknown as StockOpenWorkResponse);
    render(
      <QueryClientProvider client={queryClient}>
        <ReceivePartsForm part={filter} branchCode="DLA" client={fakeClient()} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(links);
    expect(screen.getAllByRole("link")[0]?.getAttribute("href")).toBe(count > 3 ? "/stock/orders" : "/stock/orders/order-1");
  });

  it("shows the total of the quantity at the unit price", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReceivePartsForm part={filter} branchCode="DLA" client={fakeClient()} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    await fill(userEvent.setup());
    await waitFor(() =>
      expect(document.querySelector("[data-slot=receipt-total]")?.textContent).toMatch(/50[\s,. ]?000/),
    );
  });

  it("says the invoice waits in Money when the expense is above the band", async () => {
    const { toast } = await import("../components/ui/toast.js");
    const toasts = vi.spyOn(toast, "add");
    const onDismiss = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReceivePartsForm
          part={filter}
          branchCode="DLA"
          client={fakeClient(committed({ recordStatus: "RECEIVED", children: [{ entityType: "financial_entry", id: "e1", status: "SUBMITTED", warnings: [] }] }))}
          onDismiss={onDismiss}
        />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Receive the items" }));
    await waitFor(() => expect(onDismiss).toHaveBeenCalled());
    expect(toasts).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Received: 10 pieces, Filtre à huile. The invoice waits for approval in Money." }),
    );
    toasts.mockRestore();
  });

  it("creates a missing supplier as a parts seller without leaving the form, and receives from it", async () => {
    const client = fakeClient();
    const onDismiss = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MeCtx.Provider value={technician}>
          <ReceivePartsForm part={filter} branchCode="DLA" client={client} onDismiss={onDismiss} />
        </MeCtx.Provider>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Quantity"), "10");
    await user.type(screen.getByLabelText("Unit price"), "5000");
    await user.click(screen.getByRole("combobox", { name: "Supplier" }));
    await user.type(screen.getByRole("searchbox", { name: "Search a supplier" }), "Pièces Bépanda");
    await user.click(await screen.findByRole("button", { name: "Create supplier “Pièces Bépanda”" }));
    await waitFor(() => expect((screen.getByLabelText("Type") as HTMLInputElement).value).toBe("Parts seller"));
    await user.click(screen.getByRole("button", { name: "Add supplier" }));
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Supplier" }).textContent).toContain("Pièces Bépanda"),
    );
    expect(onDismiss).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Receive the items" }));
    await waitFor(() => expect(onDismiss).toHaveBeenCalled());
    expect(client.seen.map(({ name, version }) => [name, version])).toEqual([
      ["register-supplier", 2],
      ["receive-stock", 2],
    ]);
    const created = client.seen[0]?.payload as { supplierId: string };
    expect(created).toMatchObject({ displayName: "Pièces Bépanda", type: { code: "PARTS_SELLER" } });
    expect(client.seen[1]?.payload).toMatchObject({ supplierId: created.supplierId, quantity: 10 });
    expect(client.seen[1]?.payload).not.toHaveProperty("supplierName");
  });

  it("carries the warranty and payment reference only when given", () => {
    const ids = { movementId: "m", entryId: "e" };
    const base = {
      itemId: ITEM_ID,
      branchCode: "DLA",
      quantity: 2,
      unitPriceMinor: 100,
      economicDate: "2026-12-01",
      supplierId: SUPPLIER_ID,
      paymentMethod: "MOMO" as const,
      invoice: [],
    };
    expect(toReceiveStockPayload(ids, base)).not.toHaveProperty("warrantyEndDate");
    expect(
      toReceiveStockPayload(ids, { ...base, warrantyEndDate: "2027-06-01", warrantyKmLimit: 20000, paymentReference: " MP-1 " }),
    ).toMatchObject({ supplierId: SUPPLIER_ID, warrantyEndDate: "2027-06-01", warrantyKmLimit: 20000, paymentReference: "MP-1" });
  });
});
