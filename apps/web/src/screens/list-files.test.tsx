// @vitest-environment jsdom
import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ROLES, type ActivityListItem, type AssetListItem, type PurchaseOrderListItem, type Role } from "@routiq/contracts";
import { exportedFile } from "../test/exported-file.js";
import { applyNavigate, resetSearch, useTestSearch } from "../test-router.js";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { OrdersTab } from "../purchasing/OrdersTab.js";
import { BranchProvider, branchStorageKey } from "../shell/branch-context.js";
import { PageStartProvider } from "../stock/page-start.js";
import { ActivitiesScreen } from "./ActivitiesScreen.js";
import { AssetsStub } from "./AssetsStub.js";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => applyNavigate,
  useSearch: () => useTestSearch(),
}));

const DOUALA = { id: "55555555-5555-4555-8555-555555555555", code: "DLA", name: "Douala" };
const YAOUNDE = { id: "66666666-6666-4666-8666-666666666666", code: "YDE", name: "Yaoundé" };
const identity = { username: "files-test", workspaceSlug: "files-test" };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const actor = { displayName: "Boris Etoa" } as PurchaseOrderListItem["requester"];

// Worst case: a server that sends what no list shows. None of it may reach a file.
const LEAKED = { revenueMinor: 987_654, costMinor: 987_654, phone: "LEAKED", notes: "LEAKED" };

const trip = (n: number): ActivityListItem => ({
  id: id(n),
  activityNumber: `DLA-2026-0000${n}`,
  activityType: { code: "HAULAGE_JOB", labelFr: "Transport", labelEn: "Haulage" },
  status: "OPEN",
  completeness: null,
  completenessCodes: [],
  startedAt: "2026-07-14T06:10:00.000Z",
  endedAt: null,
  customerName: "Brasseries du Cameroun",
  clientReference: "REF-NOT-ON-SCREEN",
  branchId: DOUALA.id,
  primaryAssetId: id(90),
  primaryAssetCode: "CMR-TR-014",
  legCount: 2,
  crewCount: 1,
  originName: "Douala",
  destinationName: "Bertoua",
  distanceKm: 987_654,
  driverName: "NOT-ON-SCREEN",
  ...LEAKED,
});

const vehicle = (n: number): AssetListItem => ({
  id: id(n),
  assetCode: `TR-0${n}`,
  registrationNumber: "LT 482 AB",
  manufacturer: "Mercedes",
  model: "Actros",
  lifecycleStatus: "IN_SERVICE",
  grounded: false,
  rowVersion: 1,
  category: { code: "TRUCK", labelFr: "Camion", labelEn: "Truck" },
  branch: { code: "DLA", name: "Douala" },
  ...LEAKED,
} as AssetListItem);

const order = (n: number): PurchaseOrderListItem => ({
  id: id(n),
  orderNumber: n,
  status: "WAITING_APPROVAL",
  delivery: null,
  supplier: { id: id(91), name: "Garage Akwa" },
  branch: DOUALA,
  store: { id: id(92), name: "Main store" },
  requester: actor,
  createdAt: "2026-07-14T06:10:00.000Z",
  revisionId: id(93),
  revisionNo: 1,
  submittedBy: actor,
  submittedAt: "2026-07-14T06:10:00.000Z",
  lineCount: 1,
  totalMinor: 250_000,
  currency: "XAF",
  rowVersion: 1,
  ...LEAKED,
});

/** Two pages of the list, one row each; answers `{}`-like emptiness to every other read. */
function serve(path: string, row: (n: number) => unknown) {
  const listed: URL[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://test");
    const reference = { branches: [DOUALA, YAOUNDE], assetClasses: [], companyBranches: [DOUALA, YAOUNDE] };
    if (url.pathname !== path) return Response.json({ ...reference, items: [], nextCursor: null });
    listed.push(url);
    const second = url.searchParams.has("cursor");
    return Response.json({ ...reference, items: [row(second ? 2 : 1)], nextCursor: second ? null : "next" });
  }));
  return listed;
}

function Page({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return <><header ref={setSlot} /><PageStartProvider value={slot}>{children}</PageStartProvider></>;
}

function show(list: ReactNode, role: Role) {
  const me = {
    workspaceId: "ws",
    principalId: "p",
    principalType: "HUMAN",
    membershipId: "m",
    role,
    branchScope: "ALL",
    enabledModules: ["CORE", "ASSETS", "ACTIVITIES", "FINANCE", "INVENTORY", "PURCHASING"],
    enabledPresets: ["TRUCKING"],
    timezone: "Africa/Douala",
    displayName: "Paul Mbarga",
    workspaceName: "Sotrafret",
  } as MeContext;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeCtx.Provider value={me}><BranchProvider><Page>{list}</Page></BranchProvider></MeCtx.Provider>
    </QueryClientProvider>,
  );
}

const BUYERS: readonly Role[] = ["DIRECTOR", "ADMIN", "TECHNICIAN"];

/** Every heading and cell, so a column added later is added here on purpose. Legs and Crew start hidden. */
const LISTS = [
  {
    name: "trips",
    path: "/v1/activities",
    list: <ActivitiesScreen />,
    row: trip,
    shown: "DLA-2026-00001",
    readers: ROLES,
    headings: ["Route", "Type", "Status", "Started", "Ended", "Vehicle", "Customer", "Activity no."],
    cells: (n: number) => ["Douala → Bertoua", "Haulage", "In progress", expect.any(Date), null, "CMR-TR-014", "Brasseries du Cameroun", `DLA-2026-0000${n}`],
  },
  {
    name: "vehicles",
    path: "/v1/assets",
    list: <AssetsStub />,
    row: vehicle,
    shown: "TR-01",
    readers: ROLES,
    headings: ["Asset", "Status", "Type", "Branch", "Plate"],
    cells: (n: number) => [`TR-0${n} · Mercedes Actros`, "Can drive", "Truck", "Douala", "LT 482 AB"],
  },
  {
    name: "purchase orders",
    path: "/v1/purchase-orders",
    list: <OrdersTab />,
    row: order,
    shown: "PO-0001",
    readers: BUYERS,
    headings: ["Order", "Supplier", "Deliver to", "Branch", "Total", "Requested by", "Requested on", "Status"],
    cells: (n: number) => [`PO-000${n}`, "Garage Akwa", "Main store", "Douala", 250_000, "Boris Etoa", expect.any(Date), "To approve"],
  },
];

describe.each(LISTS)("the file of $name (#884)", ({ path, list, row, shown, readers, headings, cells }) => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  beforeEach(() => {
    resetSearch();
    sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.removeItem(branchStorageKey(identity.workspaceSlug));
    sessionStore.logout(identity);
  });

  it.each(readers.map((role) => [role]))("gives %s the columns of the screen and nothing else", async (role) => {
    serve(path, row);
    show(list, role);
    await screen.findByText(shown);
    const file = await exportedFile(userEvent.setup());
    expect(file).toEqual({ name: expect.stringMatching(/^[a-z-]+-\d{4}-\d\d-\d\d\.xlsx$/), headings, rows: [cells(1), cells(2)] });
  });

  it("asks for every page in the branch on screen", async () => {
    localStorage.setItem(branchStorageKey(identity.workspaceSlug), DOUALA.id);
    const listed = serve(path, row);
    show(list, "ADMIN");
    await screen.findByText(shown);
    await exportedFile(userEvent.setup());
    expect(listed.length).toBeGreaterThan(1);
    expect(listed.map((url) => url.searchParams.get("branchId"))).toEqual(listed.map(() => DOUALA.id));
  });

  const closedTo = ROLES.filter((role) => !readers.includes(role));
  it.runIf(closedTo.length > 0)("has no file, and asks for nothing, for the roles without the list", () => {
    const listed = serve(path, row);
    for (const role of closedTo) {
      show(list, role);
      expect(screen.queryByRole("button", { name: i18n.t("dataTable.listActions") })).toBeNull();
      expect(screen.getByText("Your role does not allow this action.")).toBeTruthy();
      cleanup();
    }
    expect(listed).toEqual([]);
  });
});
