// @vitest-environment jsdom
import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { openSelect } from "../test-select.js";
import { PageStartProvider } from "../stock/page-start.js";
import { TransfersTab } from "../stock/TransfersTab.js";
import { OrdersTab } from "./OrdersTab.js";

const navigate = vi.hoisted(() => vi.fn());
const search = vi.hoisted(() => ({ status: undefined as string | undefined }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => navigate,
  useSearch: () => search,
}));
vi.mock("../shell/branch-context.js", async (original) => ({
  ...(await original<object>()),
  useCurrentBranch: () => ({
    currentBranch: undefined,
    options: [],
    ready: true,
    readsReady: true,
    setCurrentBranch: () => undefined,
  }),
}));

const BRANCHES = [
  { id: "55555555-5555-4555-8555-555555555555", code: "DLA", name: "Douala" },
  { id: "66666666-6666-4666-8666-666666666666", code: "YDE", name: "Yaoundé" },
];
const identity = { username: "orders-test", workspaceSlug: "orders-test" };

/** The page header the Stock screen gives its tabs. */
function Page({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <>
      <header ref={setSlot} />
      <PageStartProvider value={slot}>{children}</PageStartProvider>
    </>
  );
}

function show(tab: ReactNode, role: Role = "ADMIN") {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: [], nextCursor: null, companyBranches: BRANCHES }), { status: 200 })));
  const me = {
    workspaceId: "11111111-1111-4111-8111-111111111119",
    principalId: "someone",
    principalType: "HUMAN",
    membershipId: "33333333-3333-4333-8333-333333333333",
    role,
    branchScope: "ALL",
    enabledModules: ["CORE", "INVENTORY", "PURCHASING"],
    enabledPresets: ["TRUCKING"],
    timezone: "Africa/Douala",
    displayName: "Paul Mbarga",
    workspaceName: "Sotrafret",
  } as MeContext;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeCtx.Provider value={me}><Page>{tab}</Page></MeCtx.Provider>
    </QueryClientProvider>,
  );
}
describe.each([
  {
    name: "purchase orders",
    tab: <OrdersTab />,
    statuses: ["All", "To approve", "Ordered", "Rejected", "Cancelled"],
    empty: /^No purchase order yet/,
    start: "New purchase order",
  },
  {
    name: "transfers",
    tab: <TransfersTab />,
    statuses: ["All", "To approve", "To dispatch", "In transit", "Complete", "Rejected", "Cancelled"],
    empty: /^No transfer yet/,
    start: "New transfer order",
  },
])("the list of $name", ({ tab, statuses, empty, start }) => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  beforeEach(() => sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" }));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(identity);
    search.status = undefined;
  });

  it("filters by every status it can hold, and keeps the choice in the address", async () => {
    search.status = "CANCELLED";
    show(tab);
    const user = userEvent.setup();
    const status = screen.getByRole("combobox", { name: /^Status/ });
    expect(status.textContent).toContain("Status: Cancelled");
    await openSelect(user, status);
    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual(statuses);
    await user.click(screen.getByRole("option", { name: "Rejected" }));
    expect(navigate.mock.lastCall?.[0].search({ status: "CANCELLED" })).toEqual({ status: "REJECTED" });
  });

  it("offers only the start in an empty list, and moves it to the header when a filter is on", async () => {
    show(tab);
    await screen.findByText(empty);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(within(screen.getByRole("banner")).queryByRole("button")).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: start }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    cleanup();
    search.status = "REJECTED";
    show(tab);
    await screen.findByText(/in this state\.$/);
    expect(screen.getAllByRole("button", { name: start })).toHaveLength(1);
    expect(within(screen.getByRole("banner")).getByRole("button", { name: start })).toBeTruthy();
  });

  it("is closed to Finance", () => {
    show(tab, "FINANCE");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: start })).toBeNull();
  });
});
