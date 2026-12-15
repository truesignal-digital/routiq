// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Role, StockCountListItem, StockMovementListItem } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { fakeClient } from "../test/form-harness.js";
import { CountsList, PartCounts, StockCountDecisionForm } from "./Counts.js";
import { canDecideCount } from "./permissions.js";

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
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(identity);
  });

  it("lists counts waiting with counted, system and difference, and offers the Administrateur approve and reject", async () => {
    respond({ items: [count()], nextCursor: null });
    const user = renderWith(me(ADMIN, "ADMIN"), <CountsList shown="SUBMITTED" />);
    expect((await screen.findAllByText("7 counted · system 9 · −2")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Lost").length).toBeGreaterThan(0);
    await user.click(screen.getAllByRole("button", { name: /Actions/ })[0]!);
    expect(await screen.findByRole("menuitem", { name: "Approve count" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Reject count" })).toBeTruthy();
  });

  it("offers the counter no decision on their own count", async () => {
    respond({ items: [count({ countedBy: { principalId: ADMIN, displayName: "Admin Akwa", scope: "WORKSPACE" }, countedByRole: "ADMIN" })], nextCursor: null });
    renderWith(me(ADMIN, "ADMIN"), <CountsList shown="SUBMITTED" />);
    expect((await screen.findAllByText("Filtre à huile")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /Actions/ })).toBeNull();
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
    expect(within(dialog).getByText("The store changes by −2 to 7 Piece.")).toBeTruthy();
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

  it("says when parts moved since the count: the change is counted − now", async () => {
    respond({});
    renderWith(
      me(ADMIN, "ADMIN"),
      <StockCountDecisionForm surface="dialog" count={count({ onHandQuantity: 8 })} decision="approve" client={fakeClient()} onDismiss={vi.fn()} />,
    );
    expect(await screen.findByText("Parts moved since the count: the store changes by −1 to 7 Piece.")).toBeTruthy();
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

  it("shows a part's approved counts with the reason, who counted and who approved", async () => {
    const adjustment = {
      id: "99999999-9999-4999-8999-999999999999",
      movementNumber: 9,
      kind: "ADJUSTMENT",
      opening: false,
      economicDate: "2026-12-14",
      quantity: -2,
      unitPriceMinor: null,
      valueMinor: -10_000,
      currency: "XAF",
      supplierName: null,
      warrantyEndDate: null,
      flags: [],
      reversesMovementId: null,
      reversedByMovementId: null,
      location: { id: "44444444-4444-4444-8444-444444444444", name: "Magasin principal", branchId: "55555555-5555-4555-8555-555555555555" },
      asset: null,
      workOrder: null,
      returnedQuantity: null,
      count: {
        id: COUNT_ID,
        countedQuantity: 7,
        systemQuantity: 9,
        reasonCode: "DAMAGED",
        reasonText: null,
        countedBy: { principalId: TECH, displayName: "Tech Bonaberi", scope: "WORKSPACE" },
        approvedBy: { principalId: ADMIN, displayName: "Admin Akwa", scope: "WORKSPACE" },
      },
    } satisfies StockMovementListItem;
    respond({ items: [adjustment], nextCursor: null });
    renderWith(me(TECH, "TECHNICIAN"), <PartCounts item={{ id: "11111111-1111-4111-8111-111111111111", name: "Filtre à huile" }} />);
    expect((await screen.findAllByText("7 counted · −2")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Damaged").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Counted by Tech Bonaberi · approved by Admin Akwa").length).toBeGreaterThan(0);
    const fetchMock = vi.mocked(fetch);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("group=COUNTS");
  });
});
