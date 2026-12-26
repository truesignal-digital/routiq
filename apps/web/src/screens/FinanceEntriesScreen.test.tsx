// @vitest-environment jsdom
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ReactNode } from "react";
import type { UseEntriesParams } from "../finance/useEntries.js";
import { monthsWindow, shiftMonth } from "../lib/months.js";
import { workspaceMonth } from "../lib/workspace-day.js";
import { openSelect } from "../test-select.js";

/**
 * One record per distinct query key handed to `useEntries`, which is what
 * react-query turns into a request — an unchanged key is a cache hit, not a
 * fetch. Re-renders that carry identical params therefore record nothing.
 */
const issuedQueries: UseEntriesParams[] = [];

function recordQuery(params: UseEntriesParams): void {
  const previous = issuedQueries[issuedQueries.length - 1];
  if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(params)) {
    return;
  }
  issuedQueries.push(params);
}

vi.mock("react-i18next", async () => {
  const actual = await vi.importActual("react-i18next");
  return {
    ...actual,
    useTranslation: () => ({
      // Keys stand in for messages, except the one option label built from
      // data — the asset select needs distinguishable entries to pick from.
      t: (key: string, options?: Record<string, unknown>) =>
        key === "finance.entries.filters.assetOption"
          ? `${String(options?.["code"])} — ${String(options?.["name"])}`
          : key === "finance.approvals.decideRow"
            ? `${String(options?.["action"])} ${String(options?.["number"])}`
            : key === "dataTable.filterIs"
              ? `${String(options?.["name"])}: ${String(options?.["value"])}`
              : key,
      // `errorMessage` consults this instance for the module-disabled state.
      i18n: { resolvedLanguage: "en", exists: () => true, t: (key: string) => key },
    }),
    initReactI18next: {
      type: "3rdParty",
      init: () => {},
    },
  };
});

const navigate = vi.fn();
/** The route's search; the waiting view is `view=waiting` (#314). */
const routeSearch = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useParams: () => ({}),
  useSearch: () => routeSearch.current,
  Link: ({
    to,
    params,
    search,
    children,
    ...props
  }: {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, string>;
    children?: ReactNode;
  }) => {
    const path = Object.entries(params ?? {}).reduce(
      (built, [key, value]) => built.replace(`$${key}`, value),
      to,
    );
    const query = new URLSearchParams(search ?? {}).toString();
    return (
      <a href={query === "" ? path : `${path}?${query}`} {...props}>
        {children}
      </a>
    );
  },
}));

const signedIn = vi.hoisted(() => ({ role: "MANAGER" }));
vi.mock("../auth/me.js", () => ({
  useMeContext: () => ({
    principalId: "test-user",
    role: signedIn.role,
    // Maintenance adds the work order an entry belongs to (#87).
    enabledModules: ["FINANCE", "MAINTENANCE"],
  }),
}));

const pending = (id: string, entryNumber: string, submittedByPrincipalId: string) => ({
  id,
  entryNumber,
  direction: "EXPENSE",
  status: "SUBMITTED",
  category: { code: "PARTS", labelFr: "Pièces", labelEn: "Parts" },
  amountMinor: 150_000,
  currency: "XAF",
  economicDate: "2026-10-03",
  postingPeriodCode: null,
  isLatePosting: false,
  branchId: "00000000-0000-4000-8000-000000000020",
  counterpartyName: null,
  assetCodes: ["TRK-001"],
  vehicles: [{ assetCode: "TRK-001", registrationNumber: "LT 482 AB" }],
  paymentMethod: "CASH",
  estimateStatus: "ACTUAL",
  postedAt: null,
  rowVersion: 1,
  reversesEntryId: null,
  evidence: { state: "NOT_SUPPLIED", artifactCount: 0 },
  submittedByPrincipalId,
  recordedBy: { principalId: submittedByPrincipalId, displayName: "Sali", scope: "WORKSPACE" },
  submittedAt: "2026-10-03T10:00:00.000Z",
  directionDecides: false,
});

const waitingEntries = [
  pending("00000000-0000-4000-8000-0000000000d1", "FIN-014", "someone-else"),
  // The viewer's own submission: never theirs to decide.
  pending("00000000-0000-4000-8000-0000000000d2", "FIN-015", "test-user"),
];

vi.mock("../finance/useApprovals.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../finance/useApprovals.js")>()),
  useApprovals: () => ({
    data: { pages: [{ entries: waitingEntries, nextCursor: null, total: waitingEntries.length }] },
    isPending: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
}));

vi.mock("../finance/permissions.js", async (importOriginal) => ({
  recordAgainStep: (await importOriginal<typeof import("../finance/permissions.js")>()).recordAgainStep,
  canReadFinance: vi.fn(() => true),
  canReadFinanceEntries: vi.fn(() => true),
  canRecordFinance: vi.fn(() => true),
  canReverseEntry: vi.fn(() => false),
  canManagePeriods: vi.fn(() => false),
  canApproveEntries: vi.fn(() => false),
  entriesScope: vi.fn(() => "LEDGER"),
}));

const entry = {
  id: "00000000-0000-4000-8000-000000000010",
  entryNumber: "FIN-001",
  direction: "EXPENSE",
  status: "POSTED",
  category: { code: "FUEL", labelFr: "Carburant", labelEn: "Fuel" },
  amountMinor: 1000,
  currency: "XAF",
  economicDate: "2026-07-01",
  postingPeriodCode: "2026-07",
  isLatePosting: false,
  branchId: "00000000-0000-4000-8000-000000000020",
  counterpartyName: null,
  assetCodes: ["TRK-001"],
  vehicles: [{ assetCode: "TRK-001", registrationNumber: "LT 482 AB" }],
  paymentMethod: "CASH",
  estimateStatus: "ACTUAL",
  postedAt: "2026-07-01T10:00:00.000Z",
  rowVersion: 1,
  links: {
    activityId: null,
    activityNumber: null,
    workOrderId: "00000000-0000-4000-8000-0000000000c1",
    workOrderAssetId: "00000000-0000-4000-8000-0000000000a1",
    workOrderDescription: "Replace brake pads",
  },
};

const mockUseEntriesValue = {
  data: { pages: [{ entries: [entry] }] },
  isPending: false,
  isError: false,
  isFetching: false,
  isFetchingNextPage: false,
  hasNextPage: false,
  fetchNextPage: vi.fn(),
  refetch: vi.fn(),
};

vi.mock("../finance/useEntries.js", () => ({
  useEntries: (params: UseEntriesParams) => {
    recordQuery(params);
    return mockUseEntriesValue;
  },
}));

const assets = [
  {
    id: "00000000-0000-4000-8000-0000000000a1",
    assetCode: "TRK-001",
    registrationNumber: "LT-123-AB",
    manufacturer: "Toyota",
    model: "Coaster",
    lifecycleStatus: "IN_SERVICE",
    grounded: false,
    rowVersion: 1,
    category: { code: "BUS", labelFr: "Bus", labelEn: "Bus" },
    branch: { code: "DLA", name: "Douala" },
  },
  {
    id: "00000000-0000-4000-8000-0000000000a2",
    assetCode: "TRK-002",
    registrationNumber: null,
    manufacturer: null,
    model: null,
    lifecycleStatus: "IN_SERVICE",
    grounded: false,
    rowVersion: 1,
    category: { code: "BUS", labelFr: "Bus", labelEn: "Bus" },
    branch: { code: "DLA", name: "Douala" },
  },
];

vi.mock("../assets/useAssets.js", () => ({
  useAssets: () => ({
    data: { pages: [{ items: assets, nextCursor: null }] },
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
}));

// The row drawer mounts EntrySummary, which reads the entry on its own.
vi.mock("../finance/useEntry.js", () => ({
  useEntry: () => ({
    isPending: false,
    isError: false,
    data: {
      ...entry,
      recordedBy: { principalId: "someone-else", displayName: "Sali", scope: "WORKSPACE" },
      postings: [],
      evidenceFiles: [],
    },
    refetch: vi.fn(),
  }),
}));

// The category filter names its category from the list, by code.
vi.mock("../categories/useCategories.js", () => ({
  useCategories: (kind: string, enabled = true) => ({
    data: enabled && kind === "EXPENSE_CATEGORY" ? [{ code: "FUEL", labelFr: "Carburant", labelEn: "Fuel" }] : undefined,
  }),
}));

// The supplier chip names its supplier from the list, by id (#754).
const SUPPLIER_ID = "00000000-0000-4000-8000-0000000000f1";
vi.mock("../suppliers/useSuppliers.js", () => ({
  useSuppliers: () => ({
    data: {
      pages: [
        {
          items: [supplierRow({ id: SUPPLIER_ID, displayName: "Garage Tchinda" })],
          nextCursor: null,
        },
      ],
    },
  }),
}));

// The summary's history button owns a read this suite has no client for.
vi.mock("@/components/record-history-sheet.js", () => ({ RecordHistorySheet: () => null }));

import {
  canApproveEntries,
  canManagePeriods,
  canReadFinance,
  canReadFinanceEntries,
  canRecordFinance,
  canReverseEntry,
  entriesScope,
} from "../finance/permissions.js";
import { FinanceEntriesScreen } from "./FinanceEntriesScreen.js";
import { supplierRow } from "../test/supplier.js";


/** The screen states the read's own default order rather than leaving it implicit. */
const DEFAULT_SORT = "economicDate:desc";

/** jsdom never matches a width query; the table needs a nudge to render desktop. */
function mockDesktop(matches: (query: string) => boolean = () => true) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: matches(query),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks keeps implementations, so an opt-out set by one test would
  // otherwise follow the next one.
  vi.mocked(canRecordFinance).mockReturnValue(true);
  vi.mocked(canReadFinanceEntries).mockReturnValue(true);
  vi.mocked(canReadFinance).mockReturnValue(true);
  vi.mocked(canReverseEntry).mockReturnValue(false);
  vi.mocked(entriesScope).mockReturnValue("LEDGER");
  vi.mocked(canApproveEntries).mockReturnValue(false);
  vi.mocked(canManagePeriods).mockReturnValue(false);
  routeSearch.current = {};
  mockDesktop();
  issuedQueries.length = 0;
});

afterEach(cleanup);

describe("FinanceEntriesScreen", () => {
  it("keeps the accounting month a link opened it on, named and removable", async () => {
    const user = userEvent.setup();
    routeSearch.current = { periodCode: "2026-07" };
    render(<FinanceEntriesScreen />);
    expect(issuedQueries).toEqual([{ periodCode: "2026-07", sort: DEFAULT_SORT }]);

    await user.click(document.querySelector<HTMLElement>("[data-slot='money-month-chip']")!);
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: expect.objectContaining({ periodCode: undefined }) }),
    );
  });

  it("sends the chosen asset's id, never a typed UUID", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    await user.click(screen.getByRole("button", { name: "dataTable.filters" }));
    const asset = await screen.findByRole("combobox", { name: "finance.entries.detail.truck" });
    // The asset filter is a select over real assets: nothing here is typed.
    expect(asset.tagName).toBe("BUTTON");

    await user.click(asset);
    // Code plus display name; the second asset has neither make nor model, so
    // its label falls back to the bare code.
    expect(await screen.findByRole("option", { name: "TRK-002" })).toBeTruthy();
    await user.click(
      await screen.findByRole("option", { name: "TRK-001 — Toyota Coaster" }),
    );

    await waitFor(() =>
      expect(issuedQueries).toEqual([
        { sort: DEFAULT_SORT },
        { assetId: assets[0]!.id, sort: DEFAULT_SORT },
      ]),
    );
  });

  it("refetches with the new status param", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    await user.click(screen.getByRole("button", { name: "dataTable.filters" }));
    await user.click(
      await screen.findByRole("combobox", { name: "finance.entries.filters.status" }),
    );
    await user.click(
      await screen.findByRole("option", { name: "finance.entries.status.POSTED" }),
    );

    await waitFor(() =>
      expect(issuedQueries).toEqual([
        { sort: DEFAULT_SORT },
        { status: "POSTED", sort: DEFAULT_SORT },
      ]),
    );
  });

  it("lets a ledger reader switch to every line in the books (#427)", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);
    // One line per event is the default: the read is asked for nothing else.
    expect(issuedQueries).toEqual([{ sort: DEFAULT_SORT }]);

    await user.click(screen.getByRole("button", { name: "dataTable.filters" }));
    await user.click(await screen.findByRole("checkbox", { name: "finance.entries.events.booksView" }));
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: expect.objectContaining({ view: "books" }) }),
    );
    cleanup();

    routeSearch.current = { view: "books" };
    try {
      render(<FinanceEntriesScreen />);
      expect(issuedQueries.at(-1)).toEqual({ view: "books", sort: DEFAULT_SORT });
      await user.click(screen.getByRole("button", { name: "dataTable.filters" }));
      const checkbox = await screen.findByRole("checkbox", { name: "finance.entries.events.booksView" });
      expect(checkbox.getAttribute("aria-checked")).toBe("true");
    } finally {
      routeSearch.current = {};
    }
  });

  it("keeps the books view from roles outside the ledger", async () => {
    const user = userEvent.setup();
    vi.mocked(canReadFinance).mockReturnValue(false);
    routeSearch.current = { view: "books" };
    try {
      render(<FinanceEntriesScreen />);
      await user.click(screen.getByRole("button", { name: "dataTable.filters" }));
      expect(await screen.findByLabelText("finance.entries.detail.direction")).toBeTruthy();
      expect(screen.queryByRole("checkbox", { name: "finance.entries.events.booksView" })).toBeNull();
      expect(issuedQueries.at(-1)).toEqual({ sort: DEFAULT_SORT });
    } finally {
      routeSearch.current = {};
    }
  });

  it("keeps the export and the columns behind one menu, and leaves the header to the Money page (#664)", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    expect(screen.queryByRole("button", { name: "dataTable.view" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "dataTable.listActions" }));
    expect(await screen.findByRole("menuitem", { name: "finance.export.button" })).toBeTruthy();
    expect(screen.getAllByRole("menuitemcheckbox").length).toBeGreaterThan(0);
    await user.keyboard("{Escape}");
    // Title, sentence, Record an expense and the tabs belong to FinanceScreen.
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.queryByRole("link", { name: /record-expense/ })).toBeNull();
  });

  it.each([["DIRECTOR", true], ["ADMIN", true], ["FINANCE", false]])("offers the import of old expenses to who may prepare one: %s", async (role, offered) => {
    const user = userEvent.setup();
    signedIn.role = role;
    try {
      render(<FinanceEntriesScreen />);
      await user.click(screen.getByRole("button", { name: "dataTable.listActions" }));
      await screen.findByRole("menuitem", { name: "finance.export.button" });
      expect(screen.queryByRole("menuitem", { name: "imports.action" }) !== null).toBe(offered);
    } finally {
      signedIn.role = "MANAGER";
    }
  });

  it("leaves the driver's scope to the Money header, which already says it (#264, #664)", () => {
    vi.mocked(entriesScope).mockReturnValue("OWN_ENTRIES");
    render(<FinanceEntriesScreen />);
    expect(screen.queryByText("finance.entries.ownScope")).toBeNull();
  });

  it("sends the chosen order to the read, restarting the cursor", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    await user.click(
      screen.getByRole("button", { name: /finance\.entries\.detail\.amount/ }),
    );

    // A new sort is a new query key, so react-query drops the old pages rather
    // than stitching two orders together. Amounts open largest-first, which is
    // TanStack's default for a numeric column and the useful end for money.
    await waitFor(() =>
      expect(issuedQueries).toEqual([
        { sort: DEFAULT_SORT },
        { sort: "amount:desc" },
      ]),
    );

    await user.click(
      screen.getByRole("button", { name: /finance\.entries\.detail\.amount/ }),
    );
    await waitFor(() =>
      expect(issuedQueries.at(-1)).toEqual({ sort: "amount:asc" }),
    );
  });

  it("never lets the columns menu hide what names a row: what the money was for", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    await user.click(screen.getByRole("button", { name: "dataTable.listActions" }));

    const items = (await screen.findAllByRole("menuitemcheckbox")).map((item) => item.textContent);
    expect(items).not.toContain("finance.entries.detail.whatFor");
    expect(items).toContain("finance.entries.detail.entryNumber");
    expect(items).toContain("finance.entries.detail.counterparty");
  });

  it("starts with one date, and keeps the counting date and the links behind the columns menu", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    const headers = () => screen.getAllByRole("columnheader").map((header) => header.textContent);
    expect(headers()).toContain("finance.entries.detail.counterparty");
    expect(headers()).not.toContain("finance.entries.detail.postingDate");
    expect(headers()).not.toContain("finance.entries.detail.linkedTo");

    await user.click(screen.getByRole("button", { name: "dataTable.listActions" }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "finance.entries.detail.postingDate" }));
    expect(headers()).toContain("finance.entries.detail.postingDate");
  });

  it("sorts by a column still in view once the date it was sorted by is hidden (#548)", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    await user.click(screen.getByRole("button", { name: "dataTable.listActions" }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "finance.entries.detail.date" }));

    // An empty sort would send no param, and the read's default is a column nobody sees.
    await waitFor(() => expect(issuedQueries.at(-1)?.sort).not.toBe(DEFAULT_SORT));
    expect(issuedQueries.at(-1)?.sort).toBeDefined();
    const sorted = screen.getAllByRole("columnheader").filter((header) => /ascending|descending/.test(header.getAttribute("aria-sort") ?? ""));
    expect(sorted).toHaveLength(1);
  });

  it("names the work order an entry belongs to and links to it (#87)", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);
    await user.click(screen.getByRole("button", { name: "dataTable.listActions" }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "finance.entries.detail.linkedTo" }));
    await user.keyboard("{Escape}");

    const link = await screen.findByRole("link", { name: "finance.entries.detail.workOrderLink" });
    expect(link.getAttribute("href")).toBe(
      "/assets/00000000-0000-4000-8000-0000000000a1/maintenance?panel=work_order%3A00000000-0000-4000-8000-0000000000c1",
    );
  });

  it("opens the entry from a click anywhere on its row", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    await user.click(screen.getByText(/^−1\s000\sFCFA$/));

    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("offers reversal in the row menu only to a role that may reverse", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    await user.click(screen.getByRole("button", { name: "dataTable.actions" }));
    expect(
      (await screen.findAllByRole("menuitem")).map((item) => item.textContent),
    ).toEqual(["finance.entries.viewer.fullScreen"]);

    cleanup();
    // role-config: approver on a posted entry.
    vi.mocked(canReverseEntry).mockReturnValue(true);
    render(<FinanceEntriesScreen />);

    await user.click(screen.getByRole("button", { name: "dataTable.actions" }));
    expect(
      (await screen.findAllByRole("menuitem")).map((item) => item.textContent),
    ).toEqual([
      "finance.entries.viewer.fullScreen",
      "commands.reverse-entry.label",
    ]);
  });

  it("never offers Reverse on a reversal or an already-reversed entry (#130)", async () => {
    const actual = await vi.importActual<typeof import("../finance/permissions.js")>(
      "../finance/permissions.js",
    );
    vi.mocked(canReverseEntry).mockImplementation((_role, row) =>
      actual.canReverseEntry("FINANCE", row),
    );
    const original = mockUseEntriesValue.data;
    mockUseEntriesValue.data = {
      pages: [
        {
          entries: [
            {
              ...entry,
              id: "00000000-0000-4000-8000-000000000011",
              entryNumber: "FIN-002",
              amountMinor: -1000,
              reversesEntryId: entry.id,
            },
            { ...entry, status: "REVERSED", reversesEntryId: null },
          ],
        },
      ],
    };
    try {
      const user = userEvent.setup();
      render(<FinanceEntriesScreen />);
      for (const button of screen.getAllByRole("button", { name: "dataTable.actions" })) {
        await user.click(button);
        expect(
          (await screen.findAllByRole("menuitem")).map((item) => item.textContent),
        ).toEqual(["finance.entries.viewer.fullScreen"]);
        await user.keyboard("{Escape}");
        await waitFor(() => expect(screen.queryAllByRole("menuitem")).toEqual([]));
      }
    } finally {
      mockUseEntriesValue.data = original;
    }
  });

  it("sends a reversal to the detail route with the dialog already open", async () => {
    vi.mocked(canReverseEntry).mockReturnValue(true);
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    await user.click(screen.getByRole("button", { name: "dataTable.actions" }));
    await user.click(
      await screen.findByRole("menuitem", {
        name: "commands.reverse-entry.label",
      }),
    );

    // The dialog is not re-implemented here; the route opens it.
    expect(navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/finance/entries/$entryId",
      params: { entryId: entry.id },
      search: { reverse: true },
    });
  });

  it("opens the row drawer instead of leaving the list", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    await user.click(screen.getByRole("button", { name: /^Fuel/ }));

    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByRole("heading", { name: /^Fuel/ })).toBeTruthy();
    // The summary is the real field list, not a placeholder.
    expect(
      within(drawer).getByText("finance.entries.detail.paymentMethod"),
    ).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("offers Cancel entry on the record panel, opening the same dialog as the full page (#525)", async () => {
    vi.mocked(canReverseEntry).mockReturnValue(true);
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FinanceEntriesScreen />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: /^Fuel/ }));
    const drawer = await screen.findByRole("dialog");
    await user.click(
      within(drawer).getByRole("button", { name: "commands.reverse-entry.label" }),
    );

    const form = await screen.findByRole("dialog", { name: "commands.reverse-entry.label" });
    expect(within(form).getByText("finance.entries.reversal.description")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /^Fuel/ })).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("leaves Cancel entry off the record panel for a role that may not cancel", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    await user.click(screen.getByRole("button", { name: /^Fuel/ }));
    const drawer = await screen.findByRole("dialog");

    expect(
      within(drawer).queryByRole("button", { name: "commands.reverse-entry.label" }),
    ).toBeNull();
  });

  it("signs an expense with a minus in the list and leaves it unsigned on the entry itself (E2.8)", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    // Revenue and expenses share this list, so the direction carries the sign.
    expect(screen.getByText(/^−1\s000\sFCFA$/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /^Fuel/ }));
    const drawer = await screen.findByRole("dialog");
    // The record's own amount: no sign, the direction said in words beside it.
    expect(within(drawer).getByText(/^1\s000\sFCFA$/)).toBeTruthy();
    expect(within(drawer).getByText("finance.entries.detail.amountKind")).toBeTruthy();
  });

  it("hands the entry to its own route from the drawer's full-screen action", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    await user.click(screen.getByRole("button", { name: /^Fuel/ }));
    await screen.findByRole("dialog");
    await user.click(
      screen.getByRole("button", { name: "finance.entries.viewer.fullScreen" }),
    );

    expect(navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/finance/entries/$entryId",
      params: { entryId: entry.id },
    });
  });

  it("walks the cursor from the pager without changing the filter params", async () => {
    mockUseEntriesValue.hasNextPage = true;
    try {
      const user = userEvent.setup();
      render(<FinanceEntriesScreen />);

      await user.click(screen.getByRole("button", { name: "dataTable.nextPage" }));

      // Advancing the cursor is a fetch, not a new query key.
      expect(mockUseEntriesValue.fetchNextPage).toHaveBeenCalledOnce();
      expect(issuedQueries).toEqual([{ sort: DEFAULT_SORT }]);
    } finally {
      mockUseEntriesValue.hasNextPage = false;
    }
  });
});

describe("Entries tab (#664)", () => {
  it("starts with the search, the dates and the truck; the rest wait behind Filters, and no tiles stand above the list", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    expect(document.querySelector('[data-slot="metric-strip"]')).toBeNull();
    const names = () => screen.getAllByRole("combobox").map((select) => select.getAttribute("aria-label"));
    expect(names()).toEqual(["finance.entries.detail.truck"]);
    expect(screen.getByRole("searchbox", { name: "finance.entries.filters.search" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "activities.filters.from – activities.filters.to" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "dataTable.filters" }));
    await screen.findByRole("checkbox", { name: "finance.money.lens.missing" });
    expect(names().slice(1)).toEqual([
      "finance.entries.filters.status",
      "finance.entries.detail.direction",
      "finance.entries.detail.whatFor",
    ]);
  });

  it("says which truck each expense is for: code and plate, every code when shared, or none", () => {
    const { pages } = mockUseEntriesValue.data;
    pages[0]!.entries = [
      entry,
      {
        ...entry,
        id: "00000000-0000-4000-8000-000000000011",
        assetCodes: ["TRK-001", "TRK-002"],
        vehicles: [...entry.vehicles, { assetCode: "TRK-002", registrationNumber: "LT 900 CD" }],
      },
      { ...entry, id: "00000000-0000-4000-8000-000000000012", assetCodes: [], vehicles: [] },
    ];
    try {
      render(<FinanceEntriesScreen />);
      const heads = screen.getAllByRole("columnheader").map((head) => head.textContent);
      const at = heads.indexOf("finance.entries.detail.truck");
      expect(at).toBe(1);
      const cells = [...document.querySelectorAll("tbody tr")].map((row) => row.children[at]?.textContent);
      expect(cells).toEqual(["TRK-001LT 482 AB", "TRK-001, TRK-002", "finance.entries.detail.noTruck"]);
    } finally {
      pages[0]!.entries = [entry];
    }
  });

  it("filters to missing receipts, and names that beside the Filters button with a way to drop it", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);

    await user.click(screen.getByRole("button", { name: "dataTable.filters" }));
    await user.click(await screen.findByRole("checkbox", { name: "finance.money.lens.missing" }));
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ to: "/finance/entries", search: expect.objectContaining({ evidence: "MISSING" }) }),
    );

    cleanup();
    routeSearch.current = { evidence: "MISSING" };
    render(<FinanceEntriesScreen />);
    expect(issuedQueries.at(-1)).toMatchObject({ evidence: "MISSING" });
    const chip = document.querySelector("[data-slot='filter-chip']")!;
    expect(chip.textContent).toBe("finance.money.lens.missing");
    await user.click(chip as HTMLElement);
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: expect.objectContaining({ evidence: undefined }) }),
    );
  });

  it("narrows the days already on the list, and shows no count of its own beside the one in To do", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);
    await user.click(screen.getByRole("button", { name: "dataTable.filters" }));
    await user.click(await screen.findByRole("checkbox", { name: "finance.money.lens.missing" }));
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: expect.objectContaining({ evidence: "MISSING" }) }),
    );
    expect(navigate.mock.lastCall?.[0].search.economicFrom).toBeUndefined();

    cleanup();
    routeSearch.current = { economicFrom: "2026-10-01", economicTo: "2026-10-31" };
    render(<FinanceEntriesScreen />);
    await user.click(screen.getByRole("button", { name: "dataTable.filters" }));
    await user.click(await screen.findByRole("checkbox", { name: "finance.money.lens.missing" }));
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        search: expect.objectContaining({ evidence: "MISSING", economicFrom: "2026-10-01", economicTo: "2026-10-31" }),
      }),
    );
  });

  it("opens the exact days a figure was read over, names them, and drops them on request (#829)", async () => {
    const user = userEvent.setup();
    routeSearch.current = { status: "LEDGER", direction: "EXPENSE", economicFrom: "2026-07-01", economicTo: "2026-09-30" };
    render(<FinanceEntriesScreen />);

    expect(issuedQueries.at(-1)).toMatchObject({ status: "LEDGER", economicFrom: "2026-07-01", economicTo: "2026-09-30" });
    const dates = screen.getByRole("button", { name: "activities.filters.from – activities.filters.to" });
    expect([...dates.querySelectorAll("input")].map((input) => input.value)).toEqual(["1 Jul 2026", "30 Sept 2026"]);
    await user.click(dates);
    await user.click(await screen.findByRole("button", { name: "dataTable.periods.all" }));
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        search: expect.objectContaining({ economicFrom: undefined, economicTo: undefined, status: "LEDGER", direction: "EXPENSE" }),
      }),
    );
  });

  it("sets the usual periods in one tap, and shows which one the list is on", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);
    const lastMonth = monthsWindow(shiftMonth(workspaceMonth("Africa/Douala"), -1));

    await user.click(screen.getByRole("button", { name: "activities.filters.from – activities.filters.to" }));
    expect((await screen.findByRole("button", { name: "dataTable.periods.all" })).getAttribute("aria-pressed")).toBe("true");
    await user.click(screen.getByRole("button", { name: "dataTable.periods.lastMonth" }));
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        search: expect.objectContaining({ economicFrom: lastMonth.from, economicTo: lastMonth.to }),
      }),
    );
  });

  it("lists from one day on, or up to one day", () => {
    routeSearch.current = { economicFrom: "2026-10-05" };
    render(<FinanceEntriesScreen />);
    expect(issuedQueries.at(-1)).toEqual({ economicFrom: "2026-10-05", sort: DEFAULT_SORT });

    cleanup();
    routeSearch.current = { economicTo: "2026-10-05" };
    render(<FinanceEntriesScreen />);
    expect(issuedQueries.at(-1)).toEqual({ economicTo: "2026-10-05", sort: DEFAULT_SORT });
  });

  it("searches on the server, from the address", async () => {
    const user = userEvent.setup();
    render(<FinanceEntriesScreen />);
    await user.type(screen.getByRole("searchbox", { name: "finance.entries.filters.search" }), "pneus");
    await waitFor(() =>
      expect(navigate).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: expect.objectContaining({ search: "pneus" }) }),
      ),
    );

    cleanup();
    routeSearch.current = { search: "pneus" };
    render(<FinanceEntriesScreen />);
    expect(issuedQueries.at(-1)).toEqual({ search: "pneus", sort: DEFAULT_SORT });
  });

  it("says nothing matches, not that nothing was recorded, when a search finds nothing", () => {
    const shown = mockUseEntriesValue.data;
    mockUseEntriesValue.data = { pages: [{ entries: [] }] };
    try {
      render(<FinanceEntriesScreen />);
      expect(screen.getByText("finance.entries.empty")).toBeTruthy();
      cleanup();
      routeSearch.current = { search: "pneus" };
      render(<FinanceEntriesScreen />);
      expect(screen.getByText("dataTable.noMatch")).toBeTruthy();
      expect(screen.queryByText("finance.entries.empty")).toBeNull();
    } finally {
      mockUseEntriesValue.data = shown;
    }
  });

  it("lists the entries on no vehicle, never mixed with one vehicle's", async () => {
    const user = userEvent.setup();
    routeSearch.current = { assetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
    render(<FinanceEntriesScreen />);
    await openSelect(user, screen.getByRole("combobox", { name: "finance.entries.detail.truck" }));
    await user.click(await screen.findByRole("option", { name: "finance.entries.filters.noVehicle" }));
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: expect.objectContaining({ vehicle: "NONE", assetId: undefined }) }),
    );

    cleanup();
    routeSearch.current = { vehicle: "NONE", assetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
    render(<FinanceEntriesScreen />);
    expect(issuedQueries.at(-1)).toEqual({ vehicle: "NONE", sort: DEFAULT_SORT });
  });

  it("reads a whole month from an older link as that month's days", () => {
    routeSearch.current = { economicMonth: "2026-10" };
    render(<FinanceEntriesScreen />);
    expect(issuedQueries.at(-1)).toEqual({ economicFrom: "2026-10-01", economicTo: "2026-10-31", sort: DEFAULT_SORT });
  });

  it("lists a supplier's entries from a spend row, names the supplier, and drops it on request (#754)", async () => {
    const user = userEvent.setup();
    routeSearch.current = { supplier: SUPPLIER_ID, economicFrom: "2026-10-01", economicTo: "2026-10-31", status: "LEDGER", direction: "EXPENSE" };
    render(<FinanceEntriesScreen />);

    expect(issuedQueries.at(-1)).toMatchObject({ supplier: SUPPLIER_ID, economicFrom: "2026-10-01", economicTo: "2026-10-31", status: "LEDGER" });
    const chip = document.querySelector("[data-slot='money-supplier-chip']")!;
    expect(chip.textContent).toBe("finance.entries.filters.supplier");
    await user.click(chip as HTMLElement);
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        search: expect.objectContaining({ supplier: undefined, economicFrom: "2026-10-01", economicTo: "2026-10-31", status: "LEDGER" }),
      }),
    );
  });

  it("lists one category's entries from a Dashboard reason, names it, and drops it on request", async () => {
    const user = userEvent.setup();
    routeSearch.current = { category: "FUEL", economicFrom: "2026-10-01", economicTo: "2026-10-31", status: "LEDGER", direction: "EXPENSE" };
    render(<FinanceEntriesScreen />);

    expect(issuedQueries.at(-1)).toMatchObject({ category: "FUEL", economicFrom: "2026-10-01", economicTo: "2026-10-31", direction: "EXPENSE" });
    const chips = [...document.querySelectorAll<HTMLElement>("[data-slot='filter-chip']")];
    const chip = chips.find((item) => /Carburant|Fuel/.test(item.textContent ?? ""));
    expect(chip).toBeDefined();
    await user.click(chip!);
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        search: expect.objectContaining({ category: undefined, economicFrom: "2026-10-01", economicTo: "2026-10-31", direction: "EXPENSE" }),
      }),
    );
  });

  it("names the entries that point at no supplier (#754)", () => {
    routeSearch.current = { supplier: "NONE", status: "LEDGER" };
    render(<FinanceEntriesScreen />);

    expect(issuedQueries.at(-1)).toMatchObject({ supplier: "NONE" });
    expect(document.querySelector("[data-slot='money-supplier-chip']")!.textContent).toBe("finance.suppliers.notLinked");
  });

  it("never renders the approval queue: that is the To approve tab", () => {
    vi.mocked(canApproveEntries).mockReturnValue(true);
    routeSearch.current = { view: "waiting" };
    render(<FinanceEntriesScreen />);

    expect(screen.queryByRole("button", { name: /approve-entry/ })).toBeNull();
    expect(screen.getByText("FIN-001")).toBeTruthy();
  });
});
