// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type {
  IssueListItem,
  WorkOrderDetail,
  WorkOrderListItem,
  WorkOrderStatus,
} from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { openSelect } from "../test-select.js";
import { formatDateTime } from "../lib/format.js";
import type {
  UseIssuesParams,
  UseWorkOrdersParams,
} from "../maintenance/useMaintenance.js";
import { applyNavigate, resetSearch, useTestSearch } from "../test-router.js";

const WORK_ORDER_ID = "1a2b3c4d-0000-4000-8000-000000000001";
const ISSUE_ID = "5e6f7a8b-0000-4000-8000-000000000002";
const ASSET_ID = "9c0d1e2f-0000-4000-8000-000000000003";
const NEW_RECORD_ID = "0000aaaa-0000-4000-8000-00000000000f";
/** This suite's `t` returns keys: the work order's number renders as its catalog key (#608). */
const WORK_ORDER_REFERENCE = "common.recordNumber.workOrder";

const mocks = vi.hoisted(() => ({
  submit: vi.fn(),
  toastAdd: vi.fn(),
  navigate: vi.fn(),
  language: "en",
  tabStatus: "success",
}));

/** The address the screen draws its tab from; a tab link or a navigate moves it. */
const path = vi.hoisted(() => {
  let current = "/maintenance/work-orders";
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (next: string) => {
      current = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock("@tanstack/react-router", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useNavigate: () => (options: { to?: string; params?: Record<string, string>; search?: unknown }) => {
      mocks.navigate(options);
      if (typeof options.to === "string") path.set(options.to);
      applyNavigate(options);
    },
    useSearch: () => useTestSearch(),
    useRouterState: ({ select }: { select: (state: { location: { pathname: string } }) => unknown }) =>
      select({ location: { pathname: useSyncExternalStore(path.subscribe, path.get) } }),
    useMatches: ({ select }: { select: (matches: Array<{ routeId: string; status: string }>) => unknown }) =>
      select([{ routeId: `/app${useSyncExternalStore(path.subscribe, path.get)}`, status: mocks.tabStatus }]),
    Link: ({
      to,
      search: _search,
      children,
      onClick,
      ...props
    }: {
      to: string;
      search?: unknown;
      children?: ReactNode;
      onClick?: (event: { preventDefault: () => void }) => void;
    }) => (
      <a
        href={to}
        {...props}
        onClick={(event) => {
          event.preventDefault();
          onClick?.(event);
          path.set(to);
          applyNavigate({ search: {} });
        }}
      >
        {children}
      </a>
    ),
  };
});
vi.mock("@/components/ui/toast.js", () => ({ toast: { add: mocks.toastAdd } }));

vi.mock("../commands/instance.js", () => ({
  commandClient: { submit: mocks.submit },
}));

vi.mock("react-i18next", async () => {
  const actual = await vi.importActual("react-i18next");
  return {
    ...actual,
    useTranslation: () => ({
      // Command labels pass fallback keys; every key "exists" here, so the first wins.
      t: (key: string | string[], values?: Record<string, unknown>) =>
        Array.isArray(key) ? key[0] : key === "dataTable.filterIs" ? `${String(values?.["name"])}: ${String(values?.["value"])}` : key,
      i18n: {
        language: mocks.language,
        resolvedLanguage: mocks.language,
        exists: () => true,
        t: (key: string) => key,
      },
    }),
    initReactI18next: { type: "3rdParty", init: () => {} },
  };
});

// The workspace's ISSUE_TYPE list: a category travels as its code and reads
// back as the label in the viewer's language.
vi.mock("../categories/useCategories.js", async () => {
  const actual = await vi.importActual<typeof import("../categories/useCategories.js")>(
    "../categories/useCategories.js",
  );
  return {
    ...actual,
    useCategories: (kind: string, enabled?: boolean) =>
      kind === "ISSUE_TYPE"
        ? {
            data: [
              { code: "BRAKES", labelFr: "Freins", labelEn: "Brakes", defaultSafetyCritical: true },
              { code: "BODYWORK", labelFr: "Carrosserie", labelEn: "Bodywork", defaultSafetyCritical: false },
            ],
            isPending: false,
            isError: false,
          }
        : actual.useCategories(kind, enabled),
  };
});

vi.mock("../assets/useAssetOptions.js", () => ({
  useAssetOptions: () => [{ value: ASSET_ID, label: "CMR-TR-014" }],
}));

/** One record per distinct query — an unchanged params object is a cache hit. */
const issuedQueries: UseWorkOrdersParams[] = [];
const issuedIssueQueries: UseIssuesParams[] = [];

let workOrderRow: WorkOrderListItem;
let detail: WorkOrderDetail;
let issueRows: IssueListItem[];

vi.mock("../maintenance/useMaintenance.js", () => ({
  useMaintenanceSummary: () => ({
    data: {
      openIssues: 2,
      unplannedIssues: 1,
      unplannedSafetyCritical: 1,
      grounded: 1,
      approvedWorkOrders: 1,
      averageRepairDays: 3.5,
      repairsCounted: 4,
      repairWindowDays: 90,
    },
    isPending: false,
    isError: false,
  }),
  maintenanceQueryKey: (slug: string | undefined) => ["ws", slug, "maintenance"],
  useWorkOrders: (params: UseWorkOrdersParams) => {
    const previous = issuedQueries[issuedQueries.length - 1];
    if (previous === undefined || JSON.stringify(previous) !== JSON.stringify(params)) {
      issuedQueries.push(params);
    }
    return {
      data: { pages: [{ items: [workOrderRow], nextCursor: null }] },
      isError: false,
      isPending: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    };
  },
  useIssues: (params: UseIssuesParams = {}) => {
    if (!issuedIssueQueries.some((seen) => JSON.stringify(seen) === JSON.stringify(params))) {
      issuedIssueQueries.push(params);
    }
    return {
      data: { pages: [{ items: issueRows, nextCursor: null }] },
      isError: false,
      isPending: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    };
  },
  useMaintenanceInbox: () => ({
    data: { sections: [], doneWindowDays: 7 },
    isError: false,
    isPending: false,
    refetch: vi.fn(),
  }),
  useWorkOrder: () => ({
    data: detail,
    isError: false,
    isPending: false,
    refetch: vi.fn(),
  }),
}));

/** The panel over the list has its own test on the real page: maintenance/MaintenanceRecordPanel.test.tsx. */
vi.mock("../maintenance/MaintenanceRecordPanel.js", () => ({ MaintenanceRecordPanel: () => null }));

const { MaintenanceScreen } = await import("./MaintenanceScreen.js");

function makeWorkOrder(status: WorkOrderStatus): WorkOrderListItem {
  return {
    id: WORK_ORDER_ID,
    number: 7,
    status,
    description: "Remplacement des plaquettes de frein",
    asset: {
      id: ASSET_ID,
      assetCode: "CMR-TR-014",
      registrationNumber: "LT-8842-AB",
    },
    branch: {
      id: "22222222-2222-4222-8222-222222222222",
      code: "DLA",
      name: "Douala",
    },
    expectedCostMinor: 40_000,
    actualCostMinor:
      status === "COMPLETED" || status === "COMPLETION_SUBMITTED" ? 45_000 : null,
    declaredCostMinor: null,
    costOutcome: status === "COMPLETED" || status === "COMPLETION_SUBMITTED" ? "LINES" : null,
    costToCome: null,
    currency: "XAF",
    issue: { id: ISSUE_ID, number: 3, safetyCritical: true, offRoad: { since: "2026-07-31T16:30:00.000Z", until: null }, taken: true },
    createdAt: "2026-08-01T08:00:00.000Z",
    completedAt: null,
    cancelledAt: null,
    rejectedAt: status === "REJECTED" ? "2026-08-01T10:00:00.000Z" : null,
    rejectReason: status === "REJECTED" ? "Devis trop élevé, demander un second garage" : null,
    rejectedBy:
      status === "REJECTED"
        ? { principalId: "bbbb0002-0000-4000-8000-000000000002", displayName: "Paul Etoga", scope: "WORKSPACE" }
        : null,
    completionRejectReason: null,
    sentBack: null,
    takenBy: { principalId: null, displayName: null, scope: "WORKSPACE" },
    rowVersion: 3,
    createdBy: { principalId: null, displayName: null, scope: "WORKSPACE" },
    completedBy: null,
  };
}

function makeDetail(row: WorkOrderListItem): WorkOrderDetail {
  return {
    ...row,
    summary: null,
    cancelReason: null,
    resolveLinkedIssue: false,
    createdByCommandId: "7777aaaa-0000-4000-8000-000000000007",
    chronologie: [
      {
        eventId: "aaaa0001-0000-4000-8000-000000000001",
        kind: "work_order.created",
        occurredAt: "2026-08-01T08:00:00.000Z",
        note: null,
        noteCode: null,
        actor: {
          principalId: "bbbb0001-0000-4000-8000-000000000001",
          displayName: "Amina Njoya",
          scope: "WORKSPACE",
        },
      },
    ],
    costLines: [
      {
        postingId: "cccc0001-0000-4000-8000-000000000001",
        entryId: "dddd0001-0000-4000-8000-000000000001",
        entryNumber: "DLA-2026-00007",
        description: "Plaquettes avant",
        amountMinor: 45_000,
        currency: "XAF",
        economicDate: "2026-08-02",
        entryStatus: "POSTED",
      },
    ],
    pendingCostLines: [],
    refusedCostLines: [],
    otherBranchesCostMinor: 0,
  };
}

const issue: IssueListItem = {
  id: ISSUE_ID,
  number: 3,
  asset: { id: ASSET_ID, assetCode: "CMR-TR-014", registrationNumber: "LT-8842-AB" },
  branch: {
    id: "22222222-2222-4222-8222-222222222222",
    code: "DLA",
    name: "Douala",
  },
  description: "Freins qui sifflent en descente",
  safetyCritical: true,
  category: "BRAKES",
  reportedAt: "2026-07-31T16:30:00.000Z",
  reportedBy: { principalId: "bbbb0003-0000-4000-8000-000000000003", displayName: "Émilienne", scope: "WORKSPACE" },
  takenBy: null,
  takenAt: null,
  offRoad: { since: "2026-07-31T16:30:00.000Z", until: null },
  sentBack: null,
  closedBy: null,
  status: "OPEN",
  resolvedAt: null,
  resolutionNote: null,
  dismissedAt: null,
  dismissReason: null,
  workOrders: [{ id: WORK_ORDER_ID, number: 7, status: "APPROVED", sentBack: false, completedBy: null }],
  assetUnavailable: true,
  rowVersion: 2,
};

const admin: MeContext = {
  workspaceId: "00000000-0000-4000-8000-000000000001",
  principalId: "00000000-0000-4000-8000-000000000002",
  principalType: "HUMAN",
  membershipId: "00000000-0000-4000-8000-000000000003",
  displayName: "Sali Ahmadou",
  workspaceName: "Transports Ngwa",
  role: "ADMIN",
  branchScope: "ALL",
  enabledModules: ["CORE", "ASSETS", "MAINTENANCE"],
  enabledPresets: ["TRUCKING"],
  timezone: "Africa/Douala",
};

function as(role: MeContext["role"]): MeContext {
  return { ...admin, role };
}

let me: MeContext = admin;

function renderScreen(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    (
      <QueryClientProvider client={queryClient}>
        <MeCtx.Provider value={me}>
          <MaintenanceScreen />
        </MeCtx.Provider>
      </QueryClientProvider>
    ) as ReactNode,
  );
}

/** Opens the row sheet the way an operator does: through the primary cell. */
async function openSheet(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /Remplacement des plaquettes de frein/ }));
  return await screen.findByRole("dialog");
}

/** Picks a value in one of the toolbar's filters. */
async function filterBy(user: ReturnType<typeof userEvent.setup>, filter: string, option: string) {
  await openSelect(user, await screen.findByRole("combobox", { name: filter }));
  await user.click(await screen.findByRole("option", { name: option }));
}

function submittedPayload(): Record<string, unknown> {
  return mocks.submit.mock.calls[0]?.[0].payload as Record<string, unknown>;
}

function submittedEnvelope(): Record<string, unknown> {
  return mocks.submit.mock.calls[0]?.[0].envelope as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  path.set("/maintenance/work-orders");
  resetSearch();
  issuedQueries.length = 0;
  issuedIssueQueries.length = 0;
  me = admin;
  mocks.language = "en";
  mocks.tabStatus = "success";
  workOrderRow = makeWorkOrder("APPROVED");
  detail = makeDetail(workOrderRow);
  issueRows = [issue];
  sessionStore.save({
    username: "amina",
    workspaceSlug: "sotrafret",
    token: "token",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  mocks.submit.mockResolvedValue({
    ok: true,
    outcome: {
      commandId: NEW_RECORD_ID,
      recordId: NEW_RECORD_ID,
      rowVersion: 1,
      warnings: [],
      idempotentReplay: false,
    },
  });
});

afterEach(cleanup);

describe("MaintenanceScreen — a tab whose reads are still on the way", () => {
  it("holds the Overview's place until they are in, so nothing on it moves", async () => {
    path.set("/maintenance");
    mocks.tabStatus = "pending";
    renderScreen();
    expect(await screen.findByText("shell.pageLoading")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
  });

  it("keeps a list and its search box on screen while a filter loads", async () => {
    mocks.tabStatus = "pending";
    renderScreen();
    expect(await screen.findByText("Remplacement des plaquettes de frein")).toBeTruthy();
    expect(screen.queryByText("shell.pageLoading")).toBeNull();
  });
});

describe("MaintenanceScreen — work order queue", () => {
  it("lists the work orders the read returned", async () => {
    renderScreen();
    expect(await screen.findByText(WORK_ORDER_REFERENCE)).toBeTruthy();
    expect(screen.getAllByText("CMR-TR-014").length).toBeGreaterThan(0);
    expect(screen.getByText("Douala")).toBeTruthy();
    expect(
      screen.getByText("Remplacement des plaquettes de frein"),
    ).toBeTruthy();
  });

  it("asks the server to filter rather than narrowing the loaded page", async () => {
    const user = userEvent.setup();
    renderScreen();
    await screen.findByText(WORK_ORDER_REFERENCE);

    expect(issuedQueries[0]).toEqual({});

    await filterBy(user, "maintenance.workOrders.filters.status", "maintenance.workOrders.status.COMPLETED");

    // Filtering client-side would describe the loaded page, not the workshop.
    await waitFor(() => {
      expect(issuedQueries.some((query) => query.status === "COMPLETED")).toBe(true);
    });
  });

  const status = () => screen.getByRole("combobox", { name: "maintenance.workOrders.filters.status" }).textContent;

  it("lists what waits for a yes before or after the work, and what is under way", async () => {
    const user = userEvent.setup();
    renderScreen();
    await screen.findByText(WORK_ORDER_REFERENCE);
    await filterBy(user, "maintenance.workOrders.filters.status", "maintenance.workOrders.filters.toApprove");
    await waitFor(() => expect(issuedQueries.at(-1)).toEqual({ toApprove: true }));
    await filterBy(user, "maintenance.workOrders.filters.status", "maintenance.workOrders.filters.open");
    await waitFor(() => expect(issuedQueries.at(-1)).toEqual({ open: true }));
  });

  it("opens a link to rejected repairs filtered by the server, and says so in the filter (#746, #732)", async () => {
    resetSearch({ status: "REJECTED" });
    renderScreen();
    await screen.findByText(WORK_ORDER_REFERENCE);
    expect(issuedQueries.at(-1)).toEqual({ status: "REJECTED" });
    expect(status()).toContain("maintenance.workOrders.status.REJECTED");
  });

  it("opens an older link to submitted orders on the ones that wait for a yes", async () => {
    resetSearch({ status: "SUBMITTED" });
    renderScreen();
    await screen.findByText(WORK_ORDER_REFERENCE);
    expect(issuedQueries.at(-1)).toEqual({ toApprove: true });
    expect(status()).toContain("maintenance.workOrders.filters.toApprove");
  });

  it("offers the row's next step first and what takes it back last", async () => {
    const user = userEvent.setup();
    renderScreen();
    await screen.findByText(WORK_ORDER_REFERENCE);
    await user.click(screen.getByRole("button", { name: "dataTable.actions" }));
    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    expect(items[0]).toBe("commands.complete-work-order.label");
    expect(items.at(-1)).toBe("commands.cancel-work-order.label");
  });

  it("puts the list in a file, in the words on screen", async () => {
    const user = userEvent.setup();
    renderScreen();
    await screen.findByText(WORK_ORDER_REFERENCE);
    await user.click(screen.getByRole("button", { name: "dataTable.listActions" }));
    expect(await screen.findByRole("menuitem", { name: /dataTable\.export/ })).toBeTruthy();
  });

  it("owns no branch filter: the shell's switcher is the only branch state", async () => {
    renderScreen();
    await screen.findByText(WORK_ORDER_REFERENCE);
    expect(issuedQueries.at(-1)?.branchId).toBeUndefined();
  });
});

describe("MaintenanceScreen — cost columns", () => {
  const headers = async () => {
    await screen.findByText(WORK_ORDER_REFERENCE);
    return screen.getAllByRole("columnheader").map((header) => header.textContent);
  };

  it("shows Expected and Actual cost while FINANCE is on", async () => {
    me = { ...admin, enabledModules: [...admin.enabledModules, "FINANCE"] };
    renderScreen();
    expect(await headers()).toEqual(
      expect.arrayContaining([
        "maintenance.workOrders.columns.expectedCost",
        "maintenance.workOrders.columns.actualCost",
      ]),
    );
  });

  it("drops the Actual cost column while FINANCE is off, keeping the estimate (#640)", async () => {
    workOrderRow = { ...makeWorkOrder("COMPLETED"), actualCostMinor: null, costOutcome: null };
    renderScreen();
    const shown = await headers();
    expect(shown).toContain("maintenance.workOrders.columns.expectedCost");
    expect(shown).not.toContain("maintenance.workOrders.columns.actualCost");
    expect(screen.queryByText(/not recorded|notRecorded/i)).toBeNull();
  });

  it("drops both cost columns for a driver, who reads no work-order money (#390)", async () => {
    me = { ...as("DRIVER"), enabledModules: [...admin.enabledModules, "FINANCE"] };
    workOrderRow = { ...makeWorkOrder("APPROVED"), expectedCostMinor: null };
    renderScreen();
    const shown = await headers();
    expect(shown).not.toContain("maintenance.workOrders.columns.expectedCost");
    expect(shown).not.toContain("maintenance.workOrders.columns.actualCost");
  });
});

describe("MaintenanceScreen — row sheet", () => {
  it("opens the chronologie and the booked costs for the row", async () => {
    const user = userEvent.setup();
    renderScreen();

    const sheet = await openSheet(user);

    // The key stands in for "{who} opened a repair": the name is in the sentence.
    expect(within(sheet).getByText("AN")).toBeTruthy();
    expect(
      within(sheet).getByText("history.event.work_order-created"),
    ).toBeTruthy();
    expect(within(sheet).getByText("DLA-2026-00007")).toBeTruthy();
    expect(
      within(sheet).getByText("finance.entries.status.POSTED"),
    ).toBeTruthy();
  });

  it("formats XAF as whole units — a 45 000 posting is never divided", async () => {
    const user = userEvent.setup();
    renderScreen();

    const sheet = await openSheet(user);
    // Grouping differs by locale; the digits are what the invariant is about.
    const digits = (sheet.textContent ?? "").replace(/[\s\u00a0\u202f,]/g, "");
    expect(digits).toContain("45000");
    expect(digits).not.toContain("450.00");
  });

  it("names the grounding the linked signalement reports", async () => {
    const user = userEvent.setup();
    renderScreen();

    const sheet = await openSheet(user);
    // Availability is not lifecycle status: the issues read is what publishes it.
    expect(
      within(sheet).getByText("maintenance.detail.unavailableTitle"),
    ).toBeTruthy();
  });
});

describe("MaintenanceScreen — a finished repair", () => {
  it("says who puts the vehicle back on the road, asked for whoever did the repair", async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL) => {
        asked.push(String(url));
        const steps = [{ kind: "RELEASE", people: [{ name: "Awa N.", role: "ADMIN", isYou: false }], others: 0 }];
        return new Response(JSON.stringify({ steps }), { status: 200 });
      }),
    );
    try {
      const user = userEvent.setup();
      const makerId = "bbbb0001-0000-4000-8000-000000000001";
      workOrderRow = {
        ...makeWorkOrder("COMPLETED"),
        completedBy: { principalId: makerId, displayName: "Samuel Tchoumi", scope: "WORKSPACE" },
      };
      detail = makeDetail(workOrderRow);
      renderScreen();
      const sheet = await openSheet(user);
      expect(await within(sheet).findByText("nextStep.release.other")).toBeTruthy();
      const ask = new URL(asked.find((url) => url.includes("/v1/next-step")) ?? "", "http://x").searchParams;
      expect(Object.fromEntries(ask)).toEqual({
        after: "approve-work-order-closure",
        assetId: ASSET_ID,
        makerId,
        vehicleStops: "true",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("MaintenanceScreen — one start per tab", () => {
  const starts = () =>
    ["commands.report-issue.label", "commands.create-work-order.label"].filter(
      (name) => screen.queryByRole("button", { name }) !== null,
    );

  it("starts a work order from the queue and a problem from the problems", async () => {
    renderScreen();
    await screen.findByText(WORK_ORDER_REFERENCE);
    expect(starts()).toEqual(["commands.create-work-order.label"]);
    cleanup();
    path.set("/maintenance/problems");
    renderScreen();
    await screen.findByText("Freins qui sifflent en descente");
    expect(starts()).toEqual(["commands.report-issue.label"]);
  });

  it("lets a driver, who opens no work order, report a problem from any tab", async () => {
    me = as("DRIVER");
    renderScreen();
    await screen.findByText(WORK_ORDER_REFERENCE);
    expect(starts()).toEqual(["commands.report-issue.label"]);
  });
});

describe("MaintenanceScreen — state-driven actions", () => {
  function actionButton(sheet: HTMLElement, command: string) {
    return within(sheet).queryByRole("button", { name: `commands.${command}.label` });
  }

  it("offers completion and cancellation on an approved work order and nothing else", async () => {
    const user = userEvent.setup();
    renderScreen();

    const sheet = await openSheet(user);
    expect(actionButton(sheet, "complete-work-order")).toBeTruthy();
    expect(actionButton(sheet, "cancel-work-order")).toBeTruthy();
    for (const absent of [
      "approve-work-order",
      "reject-work-order",
      "approve-work-order-closure",
      "release-asset-to-service",
    ]) {
      expect(actionButton(sheet, absent), absent).toBeNull();
    }
  });

  it.each(["DIRECTOR", "ADMIN"] as const)(
    "offers approve and reject on a submitted work order to %s",
    async (role) => {
      const user = userEvent.setup();
      workOrderRow = makeWorkOrder("SUBMITTED");
      detail = makeDetail(workOrderRow);
      me = as(role);
      renderScreen();

      const sheet = await openSheet(user);
      expect(actionButton(sheet, "approve-work-order")).toBeTruthy();
      expect(actionButton(sheet, "reject-work-order")).toBeTruthy();
      expect(actionButton(sheet, "complete-work-order")).toBeNull();
    },
  );

  it("offers Finance no work-order decision", async () => {
    const user = userEvent.setup();
    workOrderRow = makeWorkOrder("SUBMITTED");
    detail = makeDetail(workOrderRow);
    me = as("FINANCE");
    renderScreen();

    const sheet = await openSheet(user);
    expect(actionButton(sheet, "approve-work-order")).toBeNull();
    expect(actionButton(sheet, "reject-work-order")).toBeNull();
    expect(actionButton(sheet, "cancel-work-order")).toBeNull();
  });

  it("lets the workshop cancel a submitted work order but not decide it", async () => {
    const user = userEvent.setup();
    workOrderRow = makeWorkOrder("SUBMITTED");
    detail = makeDetail(workOrderRow);
    me = as("TECHNICIAN");
    renderScreen();

    const sheet = await openSheet(user);
    expect(actionButton(sheet, "cancel-work-order")).toBeTruthy();
    expect(actionButton(sheet, "approve-work-order")).toBeNull();
    expect(actionButton(sheet, "reject-work-order")).toBeNull();
  });

  it("offers approve and reject completion only while the completion is submitted", async () => {
    const user = userEvent.setup();
    workOrderRow = makeWorkOrder("COMPLETION_SUBMITTED");
    detail = makeDetail(workOrderRow);
    me = as("ADMIN");
    renderScreen();

    const sheet = await openSheet(user);
    expect(actionButton(sheet, "approve-work-order-closure")).toBeTruthy();
    expect(actionButton(sheet, "reject-work-order-completion")).toBeTruthy();
    expect(actionButton(sheet, "cancel-work-order")).toBeTruthy();
    expect(actionButton(sheet, "complete-work-order")).toBeNull();
  });

  it.each(["SUBMITTED", "COMPLETION_SUBMITTED"] as const)(
    "never offers its sender the decision on their own %s work order, only to take it back",
    async (status) => {
      const user = userEvent.setup();
      me = as("ADMIN");
      const mine = { principalId: me.principalId, displayName: "Boris Tabi", scope: "WORKSPACE" as const };
      workOrderRow = { ...makeWorkOrder(status), ...(status === "SUBMITTED" ? { createdBy: mine } : { completedBy: mine }) };
      detail = makeDetail(workOrderRow);
      renderScreen();

      const sheet = await openSheet(user);
      expect(actionButton(sheet, "cancel-work-order")).toBeTruthy();
      for (const decision of [
        "approve-work-order",
        "reject-work-order",
        "approve-work-order-closure",
        "reject-work-order-completion",
      ]) {
        expect(actionButton(sheet, decision), decision).toBeNull();
      }
    },
  );

  it("offers the return to service once the work order is completed", async () => {
    const user = userEvent.setup();
    workOrderRow = makeWorkOrder("COMPLETED");
    detail = makeDetail(workOrderRow);
    renderScreen();

    const sheet = await openSheet(user);
    expect(actionButton(sheet, "release-asset-to-service")).toBeTruthy();
    expect(actionButton(sheet, "cancel-work-order")).toBeNull();
  });

  it("offers no return to service when the asset is not grounded", async () => {
    const user = userEvent.setup();
    workOrderRow = makeWorkOrder("COMPLETED");
    detail = makeDetail(workOrderRow);
    issueRows = [{ ...issue, status: "RESOLVED", assetUnavailable: false }];
    renderScreen();

    const sheet = await openSheet(user);
    expect(actionButton(sheet, "release-asset-to-service")).toBeNull();
  });

  it("closes the terminal states to every action, even for an admin", async () => {
    const user = userEvent.setup();
    me = as("ADMIN");
    workOrderRow = makeWorkOrder("REJECTED");
    detail = makeDetail(workOrderRow);
    renderScreen();

    const sheet = await openSheet(user);
    expect(within(sheet).getByRole("region", { name: "maintenance.refusal.title" })).toBeTruthy();
    for (const key of [
      "approve-work-order",
      "reject-work-order",
      "complete-work-order",
      "approve-work-order-closure",
      "reject-work-order-completion",
      "release-asset-to-service",
      "cancel-work-order",
    ]) {
      expect(actionButton(sheet, key), key).toBeNull();
    }
  });

  it("opens a refused work order on its reason, who refused it and when, above everything else (#746)", async () => {
    const user = userEvent.setup();
    workOrderRow = makeWorkOrder("REJECTED");
    detail = makeDetail(workOrderRow);
    renderScreen();

    const sheet = await openSheet(user);
    const refusal = within(sheet).getByRole("region", { name: "maintenance.refusal.title" });
    expect(within(refusal).getByText("Devis trop élevé, demander un second garage")).toBeTruthy();
    expect(within(refusal).getByText("maintenance.refusal.by")).toBeTruthy();
    expect(within(refusal).getByText("Paul Etoga")).toBeTruthy();
    expect(within(refusal).getByText("maintenance.refusal.at")).toBeTruthy();
    expect(within(refusal).getByText(formatDateTime("2026-08-01T10:00:00.000Z", "en"))).toBeTruthy();
    // At the top: before the asset and the description.
    const asset = within(sheet).getByText("maintenance.workOrders.columns.asset");
    expect(refusal.compareDocumentPosition(asset) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the Refused status and the start of the reason on the list row (#746)", async () => {
    workOrderRow = makeWorkOrder("REJECTED");
    detail = makeDetail(workOrderRow);
    renderScreen();

    const row = (await screen.findByText(WORK_ORDER_REFERENCE)).closest("tr");
    if (row === null) throw new Error("no row for the work order");
    expect(within(row).getByText("maintenance.steps.refused")).toBeTruthy();
    expect(within(row).getByText("Devis trop élevé, demander un second garage")).toBeTruthy();
  });

  it("shows no refusal on a work order that was not refused", async () => {
    const user = userEvent.setup();
    renderScreen();
    const sheet = await openSheet(user);
    expect(within(sheet).queryByRole("region", { name: "maintenance.refusal.title" })).toBeNull();
  });

  it("shows why a finished repair was sent back, by whom, and its photo (#764)", async () => {
    const user = userEvent.setup();
    const sentBack = {
      reason: "Facture des disques manquante",
      by: { principalId: "bbbb0002-0000-4000-8000-000000000002", displayName: "Paul Etoga", scope: "WORKSPACE" as const },
      at: "2026-08-03T10:00:00.000Z",
      artifacts: [
        { artifactId: "eeee0001-0000-4000-8000-000000000001", originalFileName: "disques.jpg", mimeType: "image/jpeg", sizeBytes: 120_000 },
      ],
      open: true,
    };
    detail = { ...makeDetail(workOrderRow), sentBack };
    renderScreen();

    const sheet = await openSheet(user);
    const note = within(sheet).getByRole("region", { name: "maintenance.sentBack.title" });
    expect(within(note).getByText("Facture des disques manquante")).toBeTruthy();
    expect(within(note).getByText("maintenance.sentBack.by")).toBeTruthy();
    expect(within(note).getByText("disques.jpg")).toBeTruthy();
  });

  it("shows the counter no action anywhere, whatever the status", async () => {
    me = as("CASHIER");
    for (const status of [
      "SUBMITTED",
      "APPROVED",
      "COMPLETION_SUBMITTED",
      "COMPLETED",
    ] as const) {
      const user = userEvent.setup();
      workOrderRow = makeWorkOrder(status);
      detail = makeDetail(workOrderRow);
      renderScreen();

      const sheet = await openSheet(user);
      expect(within(sheet).queryAllByRole("button", { name: /^commands\./ }))
        .toEqual([]);
      cleanup();
    }

    const user = userEvent.setup();
    renderScreen();
    // …no way to open a record either…
    expect(screen.queryByRole("button", { name: "commands.create-work-order.label" })).toBeNull();
    expect(screen.queryByRole("button", { name: "commands.report-issue.label" })).toBeNull();
    // …and no menu on an open signalement.
    await user.click(screen.getByRole("tab", { name: /^maintenance\.page\.tabs\.problems/ }));
    await screen.findByText("Freins qui sifflent en descente");
    expect(screen.queryByRole("button", { name: "dataTable.actions" })).toBeNull();
  });
});

describe("MaintenanceScreen — row sheet costs", () => {
  it("lists pending lines in Costs, marked to approve, so the list adds up to Actual cost (#642)", async () => {
    const user = userEvent.setup();
    detail = {
      ...makeDetail(workOrderRow),
      pendingCostLines: [
        {
          postingId: "cccc0002-0000-4000-8000-000000000002",
          entryId: "dddd0002-0000-4000-8000-000000000002",
          entryNumber: "DLA-2026-00009",
          description: "Disques avant",
          amountMinor: 250_000,
          currency: "XAF",
          economicDate: "2026-08-03",
          entryStatus: "SUBMITTED",
        },
      ],
    };
    renderScreen();

    const sheet = await openSheet(user);
    const costs = within(sheet).getByText("maintenance.detail.costLines").parentElement;
    if (costs === null) throw new Error("cost section missing");

    expect(within(costs).getByText("DLA-2026-00007")).toBeTruthy();
    expect(within(costs).getByText("DLA-2026-00009")).toBeTruthy();
    expect(within(costs).getByText("finance.entries.status.SUBMITTED")).toBeTruthy();
    // No second section telling the reader these are not counted.
    expect(within(sheet).queryByText("maintenance.detail.pendingCostLines")).toBeNull();
    expect(within(sheet).queryByText("maintenance.detail.pendingCostLinesHint")).toBeNull();
  });

  it("sums the lines booked in other branches into one line, without their details (#643)", async () => {
    const user = userEvent.setup();
    detail = { ...makeDetail(workOrderRow), otherBranchesCostMinor: 12_000 };
    renderScreen();

    const sheet = await openSheet(user);
    const costs = within(sheet).getByText("maintenance.detail.costLines").parentElement;
    if (costs === null) throw new Error("cost section missing");
    const other = within(costs).getByText("maintenance.detail.otherBranchesCost").closest("li");
    if (other === null) throw new Error("other-branches line missing");
    expect((other.textContent ?? "").replace(/[\s\u00a0\u202f,]/g, "")).toContain("12000");
  });

  it("shows no other-branches line when every line is the reader's", async () => {
    const user = userEvent.setup();
    renderScreen();

    const sheet = await openSheet(user);
    expect(within(sheet).queryByText("maintenance.detail.otherBranchesCost")).toBeNull();
  });

  it("keeps the estimate in the sheet while FINANCE is off, and drops the actual cost (#640)", async () => {
    const user = userEvent.setup();
    workOrderRow = { ...makeWorkOrder("COMPLETED"), actualCostMinor: null, costOutcome: null };
    detail = { ...makeDetail(workOrderRow), costLines: null, pendingCostLines: null, otherBranchesCostMinor: null };
    renderScreen();

    const sheet = await openSheet(user);
    expect(within(sheet).getByText("maintenance.workOrders.columns.expectedCost")).toBeTruthy();
    expect((sheet.textContent ?? "").replace(/[\s\u00a0\u202f,]/g, "")).toContain("40000");
    expect(within(sheet).queryByText("maintenance.workOrders.columns.actualCost")).toBeNull();
    expect(within(sheet).queryByText("maintenance.detail.costLines")).toBeNull();
  });

  it("shows a driver no cost facts and no cost sections when the server withholds the money (#390)", async () => {
    const user = userEvent.setup();
    me = as("DRIVER");
    workOrderRow = { ...makeWorkOrder("COMPLETED"), expectedCostMinor: null, actualCostMinor: null };
    detail = { ...makeDetail(workOrderRow), costLines: null, pendingCostLines: null, otherBranchesCostMinor: null };
    renderScreen();

    const sheet = await openSheet(user);
    // Withheld is not "not recorded": the cost facts are left out (#306).
    expect(within(sheet).queryByText("maintenance.workOrders.columns.expectedCost")).toBeNull();
    expect(within(sheet).queryByText("maintenance.workOrders.columns.actualCost")).toBeNull();
    expect(within(sheet).queryByText("maintenance.detail.costLines")).toBeNull();
    expect(within(sheet).queryByText("maintenance.detail.costLinesEmpty")).toBeNull();
    expect(within(sheet).queryByText("maintenance.detail.pendingCostLines")).toBeNull();
  });

});

describe("MaintenanceScreen — commands", () => {
  it("opens Complete work order in a dialog at the Line items width", async () => {
    const user = userEvent.setup();
    renderScreen();

    const sheet = await openSheet(user);
    await user.click(
      within(sheet).getByRole("button", { name: "commands.complete-work-order.label" }),
    );

    const panel = await screen.findByRole("dialog", { name: "commands.complete-work-order.label" });
    expect(panel.dataset.side).toBe("center");
    expect(panel.className).toContain("max-w-[640px]");
  });

  it("declares completion with the row's version quoted", async () => {
    const user = userEvent.setup();
    renderScreen();

    const sheet = await openSheet(user);
    await user.click(
      within(sheet).getByRole("button", { name: "commands.complete-work-order.label" }),
    );

    // The 45 000 already booked against the order is shown first, and
    // "nothing more" is the default: the close adds no line.
    expect(await screen.findByText("maintenance.close.recorded")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "maintenance.close.nothingMore" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    await user.click(screen.getByRole("radio", { name: "maintenance.report.yes" }));
    await user.click(
      screen.getByRole("button", { name: "commands.complete-work-order.submit" }),
    );

    await waitFor(() => expect(mocks.submit).toHaveBeenCalled());
    expect(mocks.submit.mock.calls[0]?.[0]).toMatchObject({
      name: "complete-work-order",
      version: 4,
    });
    expect(submittedPayload()).toMatchObject({
      workOrderId: WORK_ORDER_ID,
      currency: "XAF",
      costOutcome: "LINES",
      costLines: [],
    });
    expect("actualCostMinor" in submittedPayload()).toBe(false);
    // §5.3 optimistic concurrency — every work-order mutation quotes the version.
    expect(submittedEnvelope()["expectedVersion"]).toBe(3);
  });

  it("resolves the linked signalement by default when completing", async () => {
    const user = userEvent.setup();
    renderScreen();

    const sheet = await openSheet(user);
    await user.click(
      within(sheet).getByRole("button", { name: "commands.complete-work-order.label" }),
    );
    await screen.findByText("maintenance.close.problemFixed");
    await user.click(screen.getByRole("radio", { name: "maintenance.report.yes" }));
    await user.click(
      screen.getByRole("button", { name: "commands.complete-work-order.submit" }),
    );

    await waitFor(() => expect(mocks.submit).toHaveBeenCalled());
    expect(submittedPayload()["resolveLinkedIssue"]).toBe(true);
  });

  it("leaves the problem open when the answer is that it is not fixed", async () => {
    const user = userEvent.setup();
    renderScreen();

    const sheet = await openSheet(user);
    await user.click(
      within(sheet).getByRole("button", { name: "commands.complete-work-order.label" }),
    );
    await screen.findByText("maintenance.close.problemFixed");
    await user.click(screen.getByRole("radio", { name: "maintenance.report.no" }));
    await user.click(
      screen.getByRole("button", { name: "commands.complete-work-order.submit" }),
    );

    await waitFor(() => expect(mocks.submit).toHaveBeenCalled());
    expect(submittedPayload()["resolveLinkedIssue"]).toBe(false);
  });

  it("does not ask about a problem on preventive work", async () => {
    const user = userEvent.setup();
    workOrderRow = { ...makeWorkOrder("APPROVED"), issue: null };
    detail = makeDetail(workOrderRow);
    renderScreen();

    const sheet = await openSheet(user);
    await user.click(
      within(sheet).getByRole("button", { name: "commands.complete-work-order.label" }),
    );
    await screen.findByText("maintenance.close.recorded");
    expect(screen.queryByText("maintenance.close.problemFixed")).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "commands.complete-work-order.submit" }),
    );

    await waitFor(() => expect(mocks.submit).toHaveBeenCalled());
    expect("resolveLinkedIssue" in submittedPayload()).toBe(false);
  });

  it("rejects a submitted work order with a reason and the row's version", async () => {
    const user = userEvent.setup();
    workOrderRow = makeWorkOrder("SUBMITTED");
    detail = makeDetail(workOrderRow);
    me = as("ADMIN");
    renderScreen();

    const sheet = await openSheet(user);
    await user.click(
      within(sheet).getByRole("button", { name: "commands.reject-work-order.label" }),
    );

    // A refusal must say why: the button stays shut on an empty reason.
    const submit = await screen.findByRole("button", { name: "commands.reject-work-order.submit" });
    expect(submit.hasAttribute("disabled")).toBe(true);

    await user.type(screen.getByRole("textbox", { name: "maintenance.fields.reason" }), "Devis trop élevé");
    await user.click(
      screen.getByRole("button", { name: "commands.reject-work-order.submit" }),
    );

    await waitFor(() => expect(mocks.submit).toHaveBeenCalled());
    expect(mocks.submit.mock.calls[0]?.[0].name).toBe("reject-work-order");
    expect(submittedPayload()).toEqual({
      workOrderId: WORK_ORDER_ID,
      reason: "Devis trop élevé",
    });
    expect(submittedEnvelope()["expectedVersion"]).toBe(3);
  });

  it("sends a submitted completion back with a reason", async () => {
    const user = userEvent.setup();
    workOrderRow = makeWorkOrder("COMPLETION_SUBMITTED");
    detail = makeDetail(workOrderRow);
    me = as("ADMIN");
    renderScreen();

    const sheet = await openSheet(user);
    await user.click(
      within(sheet).getByRole("button", { name: "commands.reject-work-order-completion.label" }),
    );
    await user.type(
      await screen.findByRole("textbox", { name: "maintenance.sentBack.reason" }),
      "Facture manquante",
    );
    await user.click(await screen.findByRole("radio", { name: "maintenance.report.no" }));
    await user.click(
      screen.getByRole("button", { name: "commands.reject-work-order-completion.submit" }),
    );

    await waitFor(() => expect(mocks.submit).toHaveBeenCalled());
    expect(mocks.submit.mock.calls[0]?.[0].name).toBe("reject-work-order-completion");
    expect(submittedPayload()).toEqual({
      workOrderId: WORK_ORDER_ID,
      reason: "Facture manquante",
      safetyCritical: true,
      newIssueId: expect.any(String),
    });
    expect(mocks.submit.mock.calls[0]?.[0].version).toBe(2);
    expect(submittedEnvelope()["expectedVersion"]).toBe(3);
  });

  it("approves a submitted completion under the closure command's wire name", async () => {
    const user = userEvent.setup();
    workOrderRow = makeWorkOrder("COMPLETION_SUBMITTED");
    detail = makeDetail(workOrderRow);
    me = as("ADMIN");
    renderScreen();

    const sheet = await openSheet(user);
    await user.click(
      within(sheet).getByRole("button", { name: "commands.approve-work-order-closure.label" }),
    );
    await screen.findByLabelText("maintenance.fields.note");
    await user.click(
      screen.getByRole("button", { name: "commands.approve-work-order-closure.submit" }),
    );

    await waitFor(() => expect(mocks.submit).toHaveBeenCalled());
    expect(mocks.submit.mock.calls[0]?.[0].name).toBe("approve-work-order-closure");
    expect(submittedPayload()).toEqual({ workOrderId: WORK_ORDER_ID });
    expect(submittedEnvelope()["expectedVersion"]).toBe(3);
  });

  it("releases the asset on the completed work order it cites", async () => {
    const user = userEvent.setup();
    workOrderRow = makeWorkOrder("COMPLETED");
    detail = makeDetail(workOrderRow);
    renderScreen();

    const sheet = await openSheet(user);
    await user.click(
      within(sheet).getByRole("button", { name: "commands.release-asset-to-service.label" }),
    );
    await screen.findByLabelText("maintenance.fields.note");
    await user.click(
      screen.getByRole("button", { name: "commands.release-asset-to-service.submit" }),
    );

    await waitFor(() => expect(mocks.submit).toHaveBeenCalled());
    expect(mocks.submit.mock.calls[0]?.[0].name).toBe("release-asset-to-service");
    expect(submittedPayload()).toEqual({ assetId: ASSET_ID, workOrderId: WORK_ORDER_ID });
    expect(submittedEnvelope()["expectedVersion"]).toBe(3);
  });

  it("moves the header onto the refetched detail once completion is declared", async () => {
    const user = userEvent.setup();
    // The actual cost is Finance's figure: on screen only while FINANCE is on (#640).
    me = { ...admin, enabledModules: [...admin.enabledModules, "FINANCE"] };
    // Only the detail read learns the work order completed: the table handed
    // the drawer a row snapshot when it opened and never revises it, so a header
    // still bound to that snapshot would keep showing "Approuvé" and no cost.
    mocks.submit.mockImplementation(async () => {
      detail = {
        ...makeDetail(makeWorkOrder("COMPLETED")),
        actualCostMinor: 485_000,
        summary: "Plaquettes et disques remplacés",
      };
      return {
        ok: true,
        outcome: {
          commandId: NEW_RECORD_ID,
          recordId: WORK_ORDER_ID,
          rowVersion: 4,
          warnings: [],
          idempotentReplay: false,
        },
      };
    });

    renderScreen();
    const sheet = await openSheet(user);
    const currentStep = (panel: HTMLElement) => panel.querySelector("[data-slot=repair-steps] [aria-current=step]")?.textContent;
    expect(currentStep(sheet)).toContain("maintenance.steps.repairing");

    await user.click(
      within(sheet).getByRole("button", { name: "commands.complete-work-order.label" }),
    );
    await screen.findByText("maintenance.close.recorded");
    await user.click(screen.getByRole("radio", { name: "maintenance.report.yes" }));
    await user.click(
      screen.getByRole("button", { name: "commands.complete-work-order.submit" }),
    );

    await waitFor(() => expect(mocks.submit).toHaveBeenCalled());

    // The form closes once the server answered; the sheet is the dialog left.
    await waitFor(() => expect(currentStep(screen.getByRole("dialog"))).toContain("maintenance.steps.repaired"));
    const reopened = screen.getByRole("dialog");

    const digits = (reopened.textContent ?? "").replace(/[\s  ,]/g, "");
    expect(digits).toContain("485000");
    expect(within(reopened).getByText("Plaquettes et disques remplacés")).toBeTruthy();

    // The list row the table still holds is the stale copy — proof the header
    // is reading the detail rather than the snapshot beside it.
    expect(workOrderRow.status).toBe("APPROVED");
    expect(workOrderRow.actualCostMinor).toBeNull();
  });

  it("takes the truck off the road when the answer is that it cannot drive", async () => {
    const user = userEvent.setup();
    path.set("/maintenance/problems");
    renderScreen();

    await user.click(
      await screen.findByRole("button", { name: "commands.report-issue.label" }),
    );

    await user.click(await screen.findByRole("combobox", { name: "maintenance.fields.asset" }));
    await user.click((await screen.findAllByRole("option"))[0]!);
    await user.type(
      screen.getByLabelText("maintenance.report.what"),
      "Freins qui sifflent",
    );
    await user.click(screen.getByRole("radio", { name: "maintenance.report.no" }));
    await user.click(
      screen.getByRole("button", { name: "commands.report-issue.submit" }),
    );

    await waitFor(() => expect(mocks.submit).toHaveBeenCalled());
    expect(mocks.submit.mock.calls[0]?.[0].name).toBe("report-issue");
    expect(submittedPayload()).toMatchObject({
      assetId: ASSET_ID,
      description: "Freins qui sifflent",
      safetyCritical: true,
    });
    // Client-generated so the same signalement can be captured offline (§6).
    expect(typeof submittedPayload()["issueId"]).toBe("string");
  });

  it("opens Report a problem in a dialog, as the vehicle does", async () => {
    const user = userEvent.setup();
    path.set("/maintenance/problems");
    renderScreen();

    await user.click(
      await screen.findByRole("button", { name: "commands.report-issue.label" }),
    );

    const panel = await screen.findByRole("dialog", { name: "commands.report-issue.label" });
    expect(panel.dataset.side).toBe("center");
    expect(panel.className).toContain("max-w-[480px]");
  });
});

describe("MaintenanceScreen — signalements tab", () => {
  it("opens a problem over the list it was opened from", async () => {
    const user = userEvent.setup();
    path.set("/maintenance/problems");
    renderScreen();
    await user.click(await screen.findByRole("button", { name: /^Freins qui sifflent en descente/ }));
    const going = mocks.navigate.mock.calls.at(-1)?.[0] as { to: string; search: (previous: object) => object };
    expect(going.to).toBe(".");
    expect(going.search({ status: "OPEN" })).toEqual({ status: "OPEN", panel: `issue:${ISSUE_ID}` });
  });

  it("says in its own column which problem stops the vehicle", async () => {
    path.set("/maintenance/problems");
    renderScreen();

    const row = (await screen.findByText("Freins qui sifflent en descente")).closest("tr")!;
    expect(screen.getByRole("columnheader", { name: "maintenance.issues.columns.safety" })).toBeTruthy();
    expect(within(row).getAllByText("maintenance.issues.safetyCritical").length).toBeGreaterThan(0);
  });

  it("says a problem is safe to drive with when the truck is stopped for another one, and that the truck is stopped", async () => {
    path.set("/maintenance/problems");
    issueRows = [{ ...issue, safetyCritical: false, offRoad: null, assetUnavailable: true }];
    renderScreen();

    const row = (await screen.findByText("Freins qui sifflent en descente")).closest("tr")!;
    const cells = within(row).getAllByRole("cell");
    const under = (name: string) =>
      cells[screen.getAllByRole("columnheader").findIndex((header) => header.textContent?.includes(name))]!;
    expect(under("maintenance.issues.columns.safety").textContent).toBe("maintenance.issues.canDrive");
    expect(under("maintenance.issues.columns.asset").textContent).toContain("maintenance.issues.unavailable");
    expect(within(row).queryByText("maintenance.issues.safetyCritical")).toBeNull();
  });

  it("asks the server for the problems nobody is on, and keeps the choice in the filter", async () => {
    const user = userEvent.setup();
    path.set("/maintenance/problems");
    renderScreen();
    await screen.findByText("Freins qui sifflent en descente");
    await filterBy(user, "maintenance.issues.filters.taker", "maintenance.issues.filters.nobody");
    await waitFor(() => expect(issuedIssueQueries.at(-1)).toEqual({ taker: "NOBODY" }));
  });

  it("searches on the server, not in the rows already loaded", async () => {
    const user = userEvent.setup();
    path.set("/maintenance/problems");
    renderScreen();
    await screen.findByText("Freins qui sifflent en descente");
    await user.type(screen.getByRole("searchbox", { name: "maintenance.issues.filters.search" }), "freins");
    await waitFor(() => expect(issuedIssueQueries.at(-1)).toEqual({ search: "freins" }));
  });

  it("takes a problem from its row in one tap", async () => {
    const user = userEvent.setup();
    issueRows = [{ ...issue, workOrders: [] }];
    me = as("TECHNICIAN");
    path.set("/maintenance/problems");
    renderScreen();
    await screen.findByText("Freins qui sifflent en descente");
    await user.click(screen.getByRole("button", { name: "dataTable.actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "commands.take-issue.label" }));
    await waitFor(() => expect(mocks.submit).toHaveBeenCalled());
    expect(mocks.submit.mock.calls[0]?.[0].name).toBe("take-issue");
    expect(submittedPayload()).toEqual({ issueId: ISSUE_ID, action: "TAKE" });
  });

  it("drops both marks once the problem is resolved, even while the vehicle is off the road", async () => {
    path.set("/maintenance/problems");
    issueRows = [{ ...issue, status: "RESOLVED", assetUnavailable: true }];
    renderScreen();

    await screen.findByText("Freins qui sifflent en descente");
    expect(screen.queryByText("maintenance.issues.safetyCritical")).toBeNull();
    expect(screen.queryByText("maintenance.issues.unavailable")).toBeNull();
  });

  it.each([
    ["en", "Bodywork"],
    ["fr", "Carrosserie"],
  ])("shows the category's label in %s, never its code", async (language, label) => {
    mocks.language = language;
    issueRows = [{ ...issue, category: "BODYWORK" }];
    const user = userEvent.setup();
    renderScreen();

    await user.click(screen.getByRole("tab", { name: /^maintenance\.page\.tabs\.problems/ }));

    // Off until asked for: how serious it is matters more on the row.
    await screen.findByText("Freins qui sifflent en descente");
    await user.click(screen.getByRole("button", { name: "dataTable.listActions" }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "maintenance.issues.columns.category" }));

    expect(await screen.findByText(label)).toBeTruthy();
    expect(screen.queryByText("BODYWORK")).toBeNull();
  });

  it("opens the work-order form prefilled from a signalement row", async () => {
    const user = userEvent.setup();
    issueRows = [{ ...issue, workOrders: [] }];
    renderScreen();

    await user.click(screen.getByRole("tab", { name: /^maintenance\.page\.tabs\.problems/ }));
    await screen.findByText("Freins qui sifflent en descente");

    await user.click(screen.getByRole("button", { name: "dataTable.actions" }));
    await user.click(
      await screen.findByRole("menuitem", {
        name: "commands.create-work-order.plan.label",
      }),
    );

    // Both references are fixed by the row, so neither can be changed.
    const form = await screen.findByRole("dialog", { name: "commands.create-work-order.plan.label" });
    expect(within(form).queryByRole("combobox", { name: "maintenance.fields.asset" })).toBeNull();
    const what = screen.getByLabelText<HTMLTextAreaElement>("maintenance.create.what");
    expect(what.value).toBe("Freins qui sifflent en descente");
    await user.clear(what);
    await user.type(what, "Changer les plaquettes");
    const submitButton = screen.getByRole("button", {
      name: "commands.create-work-order.submit",
    });
    await user.type(screen.getByLabelText("maintenance.fields.expectedCost"), "45000");
    await user.click(submitButton);

    await waitFor(() => expect(mocks.submit).toHaveBeenCalled());
    expect(mocks.submit.mock.calls[0]?.[0].name).toBe("create-work-order");
    expect(submittedPayload()).toMatchObject({
      assetId: ASSET_ID,
      issueId: ISSUE_ID,
      description: "Changer les plaquettes",
      expectedCostMinor: 45_000,
    });
  });

  it("shows each signalement's status and why it was closed", async () => {
    const user = userEvent.setup();
    issueRows = [
      {
        ...issue,
        status: "DISMISSED",
        dismissedAt: "2026-08-01T09:00:00.000Z",
        dismissReason: "Doublon du signalement de lundi",
      },
    ];
    renderScreen();

    await user.click(screen.getByRole("tab", { name: /^maintenance\.page\.tabs\.problems/ }));
    await screen.findByText("Freins qui sifflent en descente");
    expect(screen.getByText("maintenance.steps.dismissed")).toBeTruthy();
    expect(screen.getByText("Doublon du signalement de lundi")).toBeTruthy();
    // A closed signalement has nothing left to decide.
    expect(screen.queryByRole("button", { name: "dataTable.actions" })).toBeNull();
  });

  it("asks the server to filter signalements by status", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(screen.getByRole("tab", { name: /^maintenance\.page\.tabs\.problems/ }));
    await filterBy(user, "maintenance.issues.filters.status", "maintenance.issues.status.OPEN");

    await waitFor(() => {
      expect(issuedIssueQueries.some((query) => query.status === "OPEN")).toBe(true);
    });
    // The sheet's lookup stays unfiltered: a closed signalement still names the grounding.
    expect(issuedIssueQueries.some((query) => query.status === undefined)).toBe(true);
  });

  it("lists the problems whose repair nobody has planned", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(screen.getByRole("tab", { name: /^maintenance\.page\.tabs\.problems/ }));
    await filterBy(user, "maintenance.issues.filters.status", "maintenance.issues.filters.toPlan");

    await waitFor(() => expect(issuedIssueQueries.at(-1)).toEqual({ unplanned: true }));
  });

  it("says the filter found nothing rather than claiming a first run", async () => {
    const user = userEvent.setup();
    issueRows = [];
    renderScreen();

    await user.click(screen.getByRole("tab", { name: /^maintenance\.page\.tabs\.problems/ }));
    await filterBy(user, "maintenance.issues.filters.status", "maintenance.issues.status.DISMISSED");

    expect(await screen.findByText("maintenance.issues.filteredEmpty")).toBeTruthy();
    expect(screen.queryByText("maintenance.issues.emptyHint")).toBeNull();
  });

  async function openIssueAction(
    user: ReturnType<typeof userEvent.setup>,
    name: string,
  ): Promise<void> {
    await user.click(screen.getByRole("tab", { name: /^maintenance\.page\.tabs\.problems/ }));
    await screen.findByText("Freins qui sifflent en descente");
    await user.click(screen.getByRole("button", { name: "dataTable.actions" }));
    await user.click(await screen.findByRole("menuitem", { name }));
  }

  it("resolves an open signalement with an optional note and its version", async () => {
    const user = userEvent.setup();
    renderScreen();

    await openIssueAction(user, "commands.resolve-issue.label");
    await user.type(
      await screen.findByLabelText("maintenance.fields.note"),
      "Collier resserré sur place",
    );
    await user.click(
      screen.getByRole("button", { name: "commands.resolve-issue.submit" }),
    );

    await waitFor(() => expect(mocks.submit).toHaveBeenCalled());
    expect(mocks.submit.mock.calls[0]?.[0].name).toBe("resolve-issue");
    expect(submittedPayload()).toEqual({
      issueId: ISSUE_ID,
      note: "Collier resserré sur place",
    });
    expect(submittedEnvelope()["expectedVersion"]).toBe(2);
  });

  it("resolves without a note when none is given", async () => {
    const user = userEvent.setup();
    renderScreen();

    await openIssueAction(user, "commands.resolve-issue.label");
    await screen.findByLabelText("maintenance.fields.note");
    await user.click(
      screen.getByRole("button", { name: "commands.resolve-issue.submit" }),
    );

    await waitFor(() => expect(mocks.submit).toHaveBeenCalled());
    expect(submittedPayload()).toEqual({ issueId: ISSUE_ID });
  });

  it("dismisses an open signalement only with a reason", async () => {
    const user = userEvent.setup();
    renderScreen();

    await openIssueAction(user, "commands.dismiss-issue.label");
    const submit = await screen.findByRole("button", {
      name: "commands.dismiss-issue.submit",
    });
    expect(submit.hasAttribute("disabled")).toBe(true);

    await user.type(screen.getByRole("textbox", { name: "maintenance.fields.reason" }), "Rien constaté");
    await user.click(
      screen.getByRole("button", { name: "commands.dismiss-issue.submit" }),
    );

    await waitFor(() => expect(mocks.submit).toHaveBeenCalled());
    expect(mocks.submit.mock.calls[0]?.[0].name).toBe("dismiss-issue");
    expect(submittedPayload()).toEqual({ issueId: ISSUE_ID, reason: "Rien constaté" });
    expect(submittedEnvelope()["expectedVersion"]).toBe(2);
  });

  it("leaves a driver's report to the workshop: no resolve, dismiss or plan", async () => {
    me = as("DRIVER");
    renderScreen();

    await userEvent.click(screen.getByRole("tab", { name: /^maintenance\.page\.tabs\.problems/ }));
    await screen.findByText("Freins qui sifflent en descente");
    expect(screen.queryByRole("button", { name: "dataTable.actions" })).toBeNull();
  });
});

// With the module off the shell never opens this screen: modules/maintenance/manifest.test.tsx.
