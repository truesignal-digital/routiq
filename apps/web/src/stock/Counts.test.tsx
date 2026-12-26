// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Role, StockCountListItem, StockMovementListItem } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { openSelect } from "../test-select.js";
import { exportedFile } from "../test/exported-file.js";
import { fakeClient } from "../test/form-harness.js";
import { CountsList, StockCountDecisionForm } from "./Counts.js";
import { ItemHistory } from "./ItemHistory.js";
import { canDecideCount } from "./permissions.js";

const navigate = vi.hoisted(() => vi.fn());
const address = vi.hoisted(() => ({ search: {} as Record<string, string> }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, search: _search, children, ...props }: { to: string; search?: unknown; children?: ReactNode }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useNavigate: () => navigate,
  useSearch: () => address.search,
}));

const identity = { username: "counts-test", workspaceSlug: "counts-test" };
const TECH = "00000000-0000-4000-8000-0000000000a1";
const ADMIN = "00000000-0000-4000-8000-0000000000a2";
const SECOND_ADMIN = "00000000-0000-4000-8000-0000000000a3";
const COUNT_ID = "77777777-7777-4777-8777-777777777777";

function count(overrides: Partial<StockCountListItem> = {}): StockCountListItem {
  return {
    id: COUNT_ID,
    status: "SUBMITTED",
    item: { id: "11111111-1111-4111-8111-111111111111", name: "Filtre à huile", unit: "PIECE" },
    location: {
      id: "44444444-4444-4444-8444-444444444444",
      name: "Magasin principal",
      branchId: "55555555-5555-4555-8555-555555555555",
      branchCode: "DLA",
    },
    countedQuantity: 7,
    systemQuantity: 9,
    differenceQuantity: -2,
    onHandQuantity: 9,
    stale: false,
    reasonCode: "LOST",
    reasonText: null,
    countedBy: { principalId: TECH, displayName: "Tech Bonaberi", scope: "WORKSPACE" },
    countedByRole: "TECHNICIAN",
    countedAt: "2026-12-14T09:00:00.000Z",
    decidedBy: null,
    decidedAt: null,
    decisionNote: null,
    rejectedReason: null,
    adjustmentMovementId: null,
    rowVersion: 1,
    ...overrides,
  };
}

function me(principalId: string, role: Role): MeContext {
  return {
    workspaceId: "00000000-0000-4000-8000-000000000001",
    principalId,
    principalType: "HUMAN",
    membershipId: "00000000-0000-4000-8000-000000000003",
    displayName: "Someone",
    workspaceName: "Transports Ngwa",
    role,
    branchScope: "ALL",
    enabledModules: ["CORE", "ASSETS", "FINANCE", "INVENTORY"],
    enabledPresets: [],
    timezone: "Africa/Douala",
  } as MeContext;
}

function respond(body: unknown) {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))));
}

function renderWith(viewer: MeContext, element: React.ReactElement) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeCtx.Provider value={viewer}>{element}</MeCtx.Provider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

describe("Stock counts (#759)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  beforeEach(() => sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" }));
  afterEach(() => {
    address.search = {};
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(identity);
  });

  it("lists counts waiting with counted, system and difference", async () => {
    respond({ items: [count()], nextCursor: null });
    renderWith(me(ADMIN, "ADMIN"), <CountsList />);
    expect((await screen.findAllByText("7 counted · system 9 · −2")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Lost").length).toBeGreaterThan(0);
  });

  it("starts on every count, and filters by status in the address", async () => {
    respond({ items: [count()], nextCursor: null });
    const user = renderWith(me(ADMIN, "ADMIN"), <CountsList />);
    await screen.findByRole("button", { name: "Filtre à huile" });
    expect(vi.mocked(fetch).mock.calls.every(([url]) => !String(url).includes("status="))).toBe(true);
    await openSelect(user, screen.getByRole("combobox", { name: /Status/ }));
    await user.click(await screen.findByRole("option", { name: "Rejected" }));
    expect(navigate.mock.lastCall?.[0].search({})).toEqual({ status: "REJECTED" });
    cleanup();
    address.search = { status: "REJECTED" };
    renderWith(me(ADMIN, "ADMIN"), <CountsList />);
    await screen.findByRole("button", { name: "Filtre à huile" });
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("status=REJECTED"))).toBe(true);
  });

  it("tells a count that waits from one that matched and needed nobody", async () => {
    respond({
      items: [count(), count({ id: "77777777-7777-4777-8777-777777777778", status: "APPROVED", differenceQuantity: 0, reasonCode: null })],
      nextCursor: null,
    });
    renderWith(me(ADMIN, "ADMIN"), <CountsList />);
    await screen.findAllByRole("button", { name: "Filtre à huile" });
    const decided = screen.getAllByRole("columnheader").findIndex((head) => head.textContent === "Decided by");
    const cells = [...document.querySelectorAll("tbody tr")].map((row) => row.children[decided]?.textContent);
    expect(cells).toEqual(["Not decided yet", i18n.t("stock.counts.matched")]);
  });

  it("says no count was ever made only when the whole list is empty", async () => {
    respond({ items: [], nextCursor: null });
    renderWith(me(ADMIN, "ADMIN"), <CountsList />);
    expect(await screen.findByText("No counts yet.")).toBeTruthy();
    cleanup();
    address.search = { status: "SUBMITTED" };
    renderWith(me(ADMIN, "ADMIN"), <CountsList />);
    expect(await screen.findByText(i18n.t("stock.counts.empty.SUBMITTED"))).toBeTruthy();
  });

  it("exports counted, system and difference as numbers", async () => {
    respond({ items: [count()], nextCursor: null });
    const user = renderWith(me(ADMIN, "ADMIN"), <CountsList />);
    await screen.findByRole("button", { name: "Filtre à huile" });
    const { headings, rows } = await exportedFile(user);
    expect(headings).toEqual(["Item", "Counted", "System", "Difference", "Reason", "Counted by", "Counted on", "Decided by", "Status"]);
    expect(rows[0]).toEqual(["Filtre à huile", 7, 9, -2, "Lost", "Tech Bonaberi", new Date(Date.UTC(2026, 11, 14)), "Not decided yet", "To approve"]);
  });

  it("says To count again for a waiting count the stock moved past, in the list, its file and its form", async () => {
    const moved = count({ onHandQuantity: 5, stale: true });
    respond({ items: [moved], nextCursor: null });
    const user = renderWith(me(ADMIN, "ADMIN"), <CountsList />);
    const name = await screen.findByRole("button", { name: "Filtre à huile" });
    const status = () => screen.getAllByText("To count again");
    expect(status().length).toBeGreaterThan(0);
    expect(screen.queryByText("To approve")).toBeNull();
    const { headings, rows } = await exportedFile(user);
    expect(rows[0]?.[headings.indexOf("Status")]).toBe("To count again");

    await user.click(name);
    const dialog = await screen.findByRole("dialog", { name: "Reject count" });
    expect(within(dialog).getByText("To count again")).toBeTruthy();
    expect(within(dialog).getByText("The stock moved since this count.")).toBeTruthy();
  });

  it("filters the counts to approve apart from those to count again", async () => {
    respond({ items: [], nextCursor: null });
    const asked = () => vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url), "http://x").searchParams);
    address.search = { status: "RECOUNT" };
    const user = renderWith(me(ADMIN, "ADMIN"), <CountsList />);
    expect(await screen.findByText("No count to make again.")).toBeTruthy();
    expect(Object.fromEntries(asked().at(-1)!)).toMatchObject({ status: "SUBMITTED", stale: "true" });
    expect(screen.queryByRole("columnheader", { name: "Decided by" })).toBeNull();
    await openSelect(user, screen.getByRole("combobox", { name: /Status/ }));
    await user.click(await screen.findByRole("option", { name: "To approve" }));
    expect(navigate.mock.lastCall?.[0].search({})).toEqual({ status: "SUBMITTED" });
    cleanup();
    address.search = { status: "SUBMITTED" };
    renderWith(me(ADMIN, "ADMIN"), <CountsList />);
    expect(await screen.findByText("No count to approve.")).toBeTruthy();
    expect(Object.fromEntries(asked().at(-1)!)).toMatchObject({ status: "SUBMITTED", stale: "false" });
  });

  it("keeps a linked count's form open, with the reason, when the refusal takes it out of the list", async () => {
    let refused = false;
    const refusal = {
      error: { code: "STOCK_COUNT_STALE", metadata: { systemQuantity: 9, onHandQuantity: 8, versionRecorded: true } },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).includes("/v1/commands/")) {
          refused = true;
          return Promise.resolve(new Response(JSON.stringify(refusal), { status: 409 }));
        }
        return Promise.resolve(new Response(JSON.stringify({ items: refused ? [] : [count()], nextCursor: null }), { status: 200 }));
      }),
    );
    address.search = { status: "SUBMITTED" };
    const user = renderWith(me(ADMIN, "ADMIN"), <CountsList decide={COUNT_ID} />);
    await user.click(await screen.findByRole("button", { name: "Approve the count" }));
    expect(await screen.findByText("No count to approve.")).toBeTruthy();
    const dialog = screen.getByRole("dialog", { name: "Approve count" });
    expect(within(dialog).getByText("To count again")).toBeTruthy();
    expect(within(dialog).getByRole("alert")).toBeTruthy();
  });

  it("opens the decision, with Reject beside it, when a count that waits for the reader is clicked", async () => {
    respond({ items: [count()], nextCursor: null });
    const onOpenItem = vi.fn();
    const user = renderWith(me(ADMIN, "ADMIN"), <CountsList onOpenItem={onOpenItem} />);
    await user.click(await screen.findByRole("button", { name: "Filtre à huile" }));
    const dialog = await screen.findByRole("dialog", { name: "Approve count" });
    await user.click(within(dialog).getByRole("button", { name: "Reject count" }));
    expect(await screen.findByRole("dialog", { name: "Reject count" })).toBeTruthy();
    expect(onOpenItem).not.toHaveBeenCalled();
  });

  it("opens the count a link asked for, and tells the page when its form closes", async () => {
    const other = count({ id: "77777777-7777-4777-8777-777777777778", countedQuantity: 3 });
    respond({ items: [other, count()], nextCursor: null });
    const onDecided = vi.fn();
    const user = renderWith(me(ADMIN, "ADMIN"), <CountsList decide={COUNT_ID} onDecided={onDecided} />);
    const dialog = await screen.findByRole("dialog", { name: "Approve count" });
    expect(within(dialog).getByText("The store changes by −2 to 7 pieces.")).toBeTruthy();
    await user.click(within(dialog).getAllByRole("button", { name: /^(Cancel|Close)$/ })[0]!);
    await waitFor(() => expect(onDecided).toHaveBeenCalledOnce());
  });

  it("opens the count a link asked for when the list on screen does not hold it", async () => {
    const newer = count({ id: "77777777-7777-4777-8777-777777777778" });
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const asked = new URL(String(input), "http://x").searchParams;
        const body =
          asked.get("countId") === COUNT_ID ? { items: [count()], nextCursor: null } : { items: [newer], nextCursor: "older" };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      }),
    );
    renderWith(me(ADMIN, "ADMIN"), <CountsList decide={COUNT_ID} />);
    expect(await screen.findByRole("dialog", { name: "Approve count" })).toBeTruthy();
  });

  it("opens nothing for a linked count the reader cannot decide", async () => {
    respond({ items: [count()], nextCursor: null });
    renderWith(me(TECH, "TECHNICIAN"), <CountsList decide={COUNT_ID} />);
    await screen.findByRole("button", { name: "Filtre à huile" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens the item for a reader with nothing to decide", async () => {
    respond({ items: [count()], nextCursor: null });
    const onOpenItem = vi.fn();
    const user = renderWith(me(TECH, "TECHNICIAN"), <CountsList onOpenItem={onOpenItem} />);
    await user.click(await screen.findByRole("button", { name: "Filtre à huile" }));
    expect(onOpenItem).toHaveBeenCalledWith(count().item);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("explains why an empty bin needs a decision despite no quantity difference", async () => {
    const row = count({
      countedQuantity: 0, systemQuantity: 0, differenceQuantity: 0, onHandQuantity: 0,
      reasonCode: "VALUE_CORRECTION",
    });
    respond({ items: [row], nextCursor: null });
    const user = renderWith(me(ADMIN, "ADMIN"), <CountsList />);
    const reason = "Clear the remaining value of an empty bin";
    expect((await screen.findAllByText(reason)).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Filtre à huile" }));
    expect(within(await screen.findByRole("dialog")).getByText(reason)).toBeTruthy();
  });

  it("offers the counter no decision on their own count", async () => {
    respond({ items: [count({ countedBy: { principalId: ADMIN, displayName: "Admin Akwa", scope: "WORKSPACE" }, countedByRole: "ADMIN" })], nextCursor: null });
    const onOpenItem = vi.fn();
    const user = renderWith(me(ADMIN, "ADMIN"), <CountsList onOpenItem={onOpenItem} />);
    await user.click(await screen.findByRole("button", { name: "Filtre à huile" }));
    expect(onOpenItem).toHaveBeenCalledWith(count().item);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("decides by Proposed 3: an Administrateur any count but their own, Direction only an Administrateur's", () => {
    const byTech = count();
    const byAdmin = count({ countedBy: { principalId: ADMIN, displayName: "A", scope: "WORKSPACE" }, countedByRole: "ADMIN" });
    expect(canDecideCount({ role: "ADMIN", principalId: SECOND_ADMIN }, byTech)).toBe(true);
    expect(canDecideCount({ role: "ADMIN", principalId: ADMIN }, byAdmin)).toBe(false);
    expect(canDecideCount({ role: "ADMIN", principalId: SECOND_ADMIN }, byAdmin)).toBe(true);
    expect(canDecideCount({ role: "DIRECTOR", principalId: SECOND_ADMIN }, byTech)).toBe(false);
    expect(canDecideCount({ role: "DIRECTOR", principalId: SECOND_ADMIN }, byAdmin)).toBe(true);
    expect(canDecideCount({ role: "TECHNICIAN", principalId: SECOND_ADMIN }, byAdmin)).toBe(false);
    expect(canDecideCount(undefined, byTech)).toBe(false);
  });

  it("approves with the movement's ids and the version seen, and says what the store becomes", async () => {
    respond({});
    const client = fakeClient();
    const onDismiss = vi.fn();
    const user = renderWith(
      me(ADMIN, "ADMIN"),
      <StockCountDecisionForm surface="dialog" count={count()} decision="approve" client={client} onDismiss={onDismiss} />,
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("The store changes by −2 to 7 pieces.")).toBeTruthy();
    expect(within(dialog).getByText("Tech Bonaberi", { exact: false })).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Approve the count" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({
      name: "approve-stock-count",
      payload: {
        countId: COUNT_ID,
        movementId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        entryId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      },
      envelope: expect.objectContaining({ expectedVersion: 1 }),
    });
    await waitFor(() => expect(onDismiss).toHaveBeenCalled());
  });

  // Owner decision (#843, 2026-12-17): a stale count cannot be approved.
  it("blocks approving a stale count, says why, and offers Reject instead", async () => {
    respond({});
    const client = fakeClient();
    const onReject = vi.fn();
    const user = renderWith(
      me(ADMIN, "ADMIN"),
      <StockCountDecisionForm
        surface="dialog"
        count={count({ onHandQuantity: 5, stale: true })}
        decision="approve"
        client={client}
        onReject={onReject}
        onDismiss={vi.fn()}
      />,
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Stock moved or could not be verified. Reject this count and count again.")).toBeTruthy();
    expect(within(dialog).getByRole("alert").textContent).toContain("Reject this count and count again.");
    expect(within(dialog).queryByText(/The store changes by/)).toBeNull();
    const approve = within(dialog).getByRole("button", { name: "Approve the count" }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    await user.click(within(dialog).getByRole("button", { name: "Reject count" }));
    expect(onReject).toHaveBeenCalledTimes(1);
    expect(client.seen).toHaveLength(0);
  });

  it("blocks a stale count even when the quantities net to the same figure", async () => {
    respond({});
    renderWith(
      me(ADMIN, "ADMIN"),
      <StockCountDecisionForm surface="dialog" count={count({ stale: true })} decision="approve" client={fakeClient()} onDismiss={vi.fn()} />,
    );
    expect(await screen.findByText("Stock moved or could not be verified. Reject this count and count again.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Approve the count" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("leaves Reject available on a stale count", async () => {
    respond({});
    const client = fakeClient();
    const user = renderWith(
      me(ADMIN, "ADMIN"),
      <StockCountDecisionForm surface="dialog" count={count({ stale: true })} decision="reject" client={client} onDismiss={vi.fn()} />,
    );
    await user.type(await screen.findByLabelText(/Reason for rejecting/), "Recompter");
    await user.click(screen.getByRole("button", { name: "Reject the count" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({ name: "reject-stock-count", payload: { countId: COUNT_ID, reason: "Recompter" } });
  });

  it("shows the stale explanation and blocks approval when the server answers STOCK_COUNT_STALE", async () => {
    respond({ items: [], nextCursor: null });
    const client = fakeClient({
      ok: false,
      code: "STOCK_COUNT_STALE",
      metadata: { systemQuantity: 9, onHandQuantity: 8, versionRecorded: true },
    });
    const onReject = vi.fn();
    const onDismiss = vi.fn();
    const user = renderWith(
      me(ADMIN, "ADMIN"),
      <StockCountDecisionForm surface="dialog" count={count()} decision="approve" client={client} onReject={onReject} onDismiss={onDismiss} />,
    );
    const dialog = await screen.findByRole("dialog");
    const approve = within(dialog).getByRole("button", { name: "Approve the count" }) as HTMLButtonElement;
    expect(approve.disabled).toBe(false);
    const inStoreNow = () => within(dialog).getByText("In the store now").nextElementSibling?.textContent;
    expect(inStoreNow()).toContain("9");
    await user.click(approve);
    expect(await within(dialog).findByText("Stock moved or could not be verified. Reject this count and count again.")).toBeTruthy();
    expect(client.seen).toHaveLength(1);
    expect((within(dialog).getByRole("button", { name: "Approve the count" }) as HTMLButtonElement).disabled).toBe(true);
    expect(inStoreNow()).toContain("8");
    await user.click(within(dialog).getByRole("button", { name: "Reject count" }));
    expect(onReject).toHaveBeenCalledWith(expect.objectContaining({ onHandQuantity: 8, stale: true }));
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("keeps the refused quantity when the decider switches to Reject from the list", async () => {
    const refusal = {
      error: { code: "STOCK_COUNT_STALE", metadata: { systemQuantity: 9, onHandQuantity: 8, versionRecorded: true } },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) =>
        Promise.resolve(
          String(input).includes("/v1/commands/")
            ? new Response(JSON.stringify(refusal), { status: 409 })
            : new Response(JSON.stringify({ items: [count()], nextCursor: null }), { status: 200 }),
        ),
      ),
    );
    const user = renderWith(me(ADMIN, "ADMIN"), <CountsList />);
    await user.click(await screen.findByRole("button", { name: "Filtre à huile" }));
    await user.click(await screen.findByRole("button", { name: "Approve the count" }));
    await user.click(await screen.findByRole("button", { name: "Reject count" }));
    const rejecting = await screen.findByRole("dialog", { name: "Reject count" });
    expect(within(rejecting).getByText("In the store now").nextElementSibling?.textContent).toContain("8");
  });

  it("rejects only with a reason", async () => {
    respond({});
    const client = fakeClient();
    const user = renderWith(
      me(ADMIN, "ADMIN"),
      <StockCountDecisionForm surface="dialog" count={count()} decision="reject" client={client} onDismiss={vi.fn()} />,
    );
    const submit = await screen.findByRole("button", { name: "Reject the count" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText(/Reason for rejecting/), "Recompter demain");
    await user.click(submit);
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({
      name: "reject-stock-count",
      payload: { countId: COUNT_ID, reason: "Recompter demain" },
    });
  });

  it.each([
    { quantity: -2, counted: 7, system: 9, reasonCode: "DAMAGED", label: "Damaged", why: "7 counted, 9 in the system", change: "−2" },
    { quantity: 0, counted: 0, system: 0, reasonCode: "VALUE_CORRECTION", label: "Clear the remaining value of an empty bin", why: "0 counted, 0 in the system", change: "0" },
  ] as const)("shows an approved $reasonCode count and both people in item history", async ({ quantity, counted, system, reasonCode, label, why, change }) => {
    const adjustment = {
      id: "99999999-9999-4999-8999-999999999999",
      movementNumber: 9,
      kind: "ADJUSTMENT",
      opening: false,
      economicDate: "2026-12-14",
      quantity,
      unitPriceMinor: null,
      valueMinor: -10_000,
      currency: "XAF",
      supplierId: null,
      supplierName: null,
      warrantyEndDate: null,
      flags: [],
      reversesMovementId: null,
      reversedByMovementId: null,
      location: { id: "44444444-4444-4444-8444-444444444444", name: "Magasin principal", branchId: "55555555-5555-4555-8555-555555555555" },
      asset: null,
      workOrder: null,
      returnedQuantity: null,
      purchaseOrder: null,
      transferOrder: null,
      count: {
        id: COUNT_ID,
        countedQuantity: counted,
        systemQuantity: system,
        reasonCode,
        reasonText: null,
        countedBy: { principalId: TECH, displayName: "Tech Bonaberi", scope: "WORKSPACE" },
        approvedBy: { principalId: ADMIN, displayName: "Admin Akwa", scope: "WORKSPACE" },
      },
    } satisfies StockMovementListItem;
    respond({ items: [adjustment], nextCursor: null });
    renderWith(me(TECH, "TECHNICIAN"), <ItemHistory item={{ id: "11111111-1111-4111-8111-111111111111", name: "Filtre à huile", unit: "PIECE" }} />);
    const line = await waitFor(() => {
      const found = document.querySelector('[data-slot="item-history"] li');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(line.textContent).toContain(why);
    expect(line.textContent).toContain(label);
    expect(line.textContent).toContain("Counted by Tech Bonaberi · approved by Admin Akwa");
    expect(line.lastElementChild?.textContent).toContain(change);
  });
});
