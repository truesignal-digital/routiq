// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PeriodRead } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { i18n } from "../i18n/index.js";
import { openSelect } from "../test-select.js";
import { FinancePeriodsScreen } from "./FinancePeriodsScreen.js";

const mocks = vi.hoisted(() => ({
  createCommandIntent: vi.fn(),
  usePeriods: vi.fn(),
  toastAdd: vi.fn(),
  navigate: vi.fn(),
  downloadTable: vi.fn(),
}));

vi.mock("@/components/ui/toast.js", () => ({
  toast: { add: mocks.toastAdd },
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));

vi.mock("@/components/table-export", async () => ({
  ...(await vi.importActual("@/components/table-export")),
  downloadTable: mocks.downloadTable,
}));

vi.mock("../commands/intent.js", () => ({
  createCommandIntent: mocks.createCommandIntent,
}));

vi.mock("../finance/usePeriods.js", () => ({
  usePeriods: mocks.usePeriods,
}));

/** The month the server says it is in the workspace's time zone (#591). */
const CURRENT = "2026-10";

const director: MeContext = {
  workspaceId: "00000000-0000-4000-8000-000000000001",
  principalId: "00000000-0000-4000-8000-000000000002",
  principalType: "HUMAN",
  membershipId: "00000000-0000-4000-8000-000000000003",
  displayName: "Sali Ahmadou",
  workspaceName: "Transports Ngwa",
  role: "DIRECTOR",
  branchScope: "ALL",
  enabledModules: ["CORE", "FINANCE"],
  enabledPresets: ["TRUCKING", "PASSENGER_TRANSPORT"],
  timezone: "Africa/Douala",
};

function renderScreen(me: MeContext = director, client = new QueryClient()) {
  return render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        MeCtx.Provider,
        { value: me },
        createElement(FinancePeriodsScreen),
      ),
    ),
  );
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

/** jsdom never matches a width query; the table needs a nudge to render desktop. */
function mockDesktop() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: true,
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

/** Months top to bottom, read through each row's first cell. */
function monthsInOrder(): string[] {
  return screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[0]?.textContent ?? "");
}

/** Lock and reopen moved off the row into its ⋯ menu. Row 0 is the open
 * current period, row 1 the locked one. */
async function chooseRowAction(
  user: ReturnType<typeof userEvent.setup>,
  rowIndex: number,
  name: string,
) {
  await user.click(screen.getAllByRole("button", { name: "Actions" })[rowIndex]!);
  await user.click(await screen.findByRole("menuitem", { name }));
}

/** A month that is over has its button on the row, not in the menu. */
async function closePastMonth(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Close the month" }));
}

function showPeriods(periods: PeriodRead[], currentPeriodCode = CURRENT) {
  mocks.usePeriods.mockReturnValue({
    data: { currentPeriodCode, periods },
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  });
}

const openMonth = (periodCode: string, counts: Partial<PeriodRead> = {}): PeriodRead => ({
  periodCode,
  status: "OPEN",
  lockedAt: null,
  entryCount: 3,
  rowVersion: 1,
  ...counts,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockDesktop();
  mocks.usePeriods.mockReturnValue({
    data: {
      currentPeriodCode: CURRENT,
      periods: [
        {
          periodCode: CURRENT,
          status: "OPEN",
          lockedAt: null,
          entryCount: 2,
          rowVersion: 1,
        },
        {
          periodCode: "2026-06",
          status: "LOCKED",
          lockedAt: "2026-07-01T10:00:00.000Z",
          entryCount: 4,
          rowVersion: 2,
        },
      ],
    },
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  });
});

afterEach(cleanup);

describe("finance period command routing", () => {
  it("dispatches lock then reopen through their distinct commands", async () => {
    const submissionOrder: string[] = [];
    mocks.createCommandIntent.mockImplementation(
      (_client: unknown, commandName: string) => ({
        current: vi.fn(),
        submit: vi.fn(async () => {
          submissionOrder.push(commandName);
          return {
            ok: true,
            outcome: {
              commandId: crypto.randomUUID(),
              recordId: crypto.randomUUID(),
              rowVersion: 1,
              warnings: [],
              idempotentReplay: false,
            },
          };
        }),
      }),
    );
    const user = userEvent.setup();
    renderScreen();

    await chooseRowAction(user, 0, "Close the month");
    const dialog = screen.getByRole("alertdialog", { name: "Close October 2026?" });
    expect(within(dialog).getAllByRole("button").map((button) => button.textContent))
      .toEqual(["Cancel", "Close the month"]);
    await user.click(screen.getByRole("button", { name: "Close the month" }));
    await waitFor(() => expect(submissionOrder).toEqual(["lock-period"]));
    expect(mocks.toastAdd).toHaveBeenCalledWith({
      type: "success",
      title: "Month closed",
    });

    await chooseRowAction(user, 1, "Open the month again");
    await user.type(screen.getByLabelText("Why open it again?"), "Correction needed");
    await user.click(screen.getByRole("button", { name: "Open the month again" }));

    await waitFor(() =>
      expect(submissionOrder).toEqual(["lock-period", "reopen-period"]),
    );
  });

  // #571: both commands version-check a stored period row, so the screen must
  // send the row version it showed; without it the server answers
  // EXPECTED_VERSION_REQUIRED and the month never locks.
  it("sends the row version it shows with lock and reopen", async () => {
    const submits = new Map<string, ReturnType<typeof vi.fn>>();
    mocks.createCommandIntent.mockImplementation(
      (_client: unknown, commandName: string) => {
        const submit = vi.fn(async () => ({
          ok: true,
          outcome: {
            commandId: crypto.randomUUID(),
            recordId: crypto.randomUUID(),
            rowVersion: 9,
            warnings: [],
            idempotentReplay: false,
          },
        }));
        submits.set(commandName, submit);
        return { current: vi.fn(), submit };
      },
    );
    const user = userEvent.setup();
    renderScreen();

    await chooseRowAction(user, 0, "Close the month");
    await user.click(screen.getByRole("button", { name: "Close the month" }));
    await waitFor(() =>
      expect(submits.get("lock-period")).toHaveBeenCalledWith(
        { periodCode: CURRENT },
        { expectedVersion: 1 },
      ),
    );

    await chooseRowAction(user, 1, "Open the month again");
    await user.type(screen.getByLabelText("Why open it again?"), "Correction needed");
    await user.click(screen.getByRole("button", { name: "Open the month again" }));
    await waitFor(() =>
      expect(submits.get("reopen-period")).toHaveBeenCalledWith(
        { periodCode: "2026-06", reason: "Correction needed" },
        { expectedVersion: 2 },
      ),
    );
  });

  it("locks the current month at version 0 when the server has no row for it yet", async () => {
    mocks.usePeriods.mockReturnValue({
      data: { periods: [], currentPeriodCode: CURRENT },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    });
    const submit = vi.fn(async () => ({
      ok: true,
      outcome: {
        commandId: crypto.randomUUID(),
        recordId: crypto.randomUUID(),
        rowVersion: 2,
        warnings: [],
        idempotentReplay: false,
      },
    }));
    mocks.createCommandIntent.mockReturnValue({ current: vi.fn(), submit });
    const user = userEvent.setup();
    renderScreen();

    await chooseRowAction(user, 0, "Close the month");
    await user.click(screen.getByRole("button", { name: "Close the month" }));
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(
        { periodCode: CURRENT },
        { expectedVersion: 0 },
      ),
    );
  });

  it("refetches the months after a version conflict so the next try sends the fresh version", async () => {
    const submit = vi.fn(async () => ({ ok: false, code: "VERSION_CONFLICT" }));
    mocks.createCommandIntent.mockReturnValue({ current: vi.fn(), submit });
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const user = userEvent.setup();
    renderScreen(director, queryClient);

    await chooseRowAction(user, 0, "Close the month");
    await user.click(screen.getByRole("button", { name: "Close the month" }));

    expect(
      await within(screen.getByRole("alertdialog")).findByText(
        "Someone else modified this record. Refresh, then reapply your changes.",
      ),
    ).toBeTruthy();
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["ws", undefined, "finance", "periods"],
    });
  });

  it("lets Finance lock a period but leaves reopening to the Director", async () => {
    const user = userEvent.setup();
    renderScreen({ ...director, role: "FINANCE" });

    const menus = screen.getAllByRole("button", { name: "Actions" });
    // Only the open period's row has a menu: the locked one offers Finance nothing.
    expect(menus).toHaveLength(1);
    await user.click(menus[0]!);
    expect(await screen.findByRole("menuitem", { name: "Close the month" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Open the month again" })).toBeNull();
  });

  it.each(["ADMIN", "CASHIER", "TECHNICIAN", "DRIVER"] as const)(
    "shows %s no period actions at all",
    (role) => {
      renderScreen({ ...director, role });
      expect(screen.queryAllByRole("button", { name: "Actions" })).toHaveLength(0);
    },
  );

  it("cancels reopen without dispatching", async () => {
    const user = userEvent.setup();
    renderScreen();

    await chooseRowAction(user, 1, "Open the month again");
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).toBeNull(),
    );
    expect(mocks.createCommandIntent).not.toHaveBeenCalled();
  });

  // T5: a Director reopening a month is told what reopening does.
  it("says what reopening does in the reopen dialog", async () => {
    const user = userEvent.setup();
    renderScreen();

    await chooseRowAction(user, 1, "Open the month again");

    expect(screen.getByRole("dialog", { name: "Open June 2026 again?" }).textContent).toContain(
      "The month takes entries again: entries that were waiting can be approved, and counted entries can be cancelled.",
    );
  });

  // The periods read is unpaginated, so client-side sorting reorders the whole
  // list — the reason these headers carry a sort control and the entries table's
  // headers do not.
  it("reorders the whole list from a column header, newest period first by default", async () => {
    const user = userEvent.setup();
    renderScreen();

    expect(monthsInOrder()).toEqual(["October 2026", "June 2026"]);

    // Busiest period first: 2026-06 holds four entries, the current one two.
    await user.click(screen.getByRole("button", { name: "Entries" }));
    expect(monthsInOrder()).toEqual(["June 2026", "October 2026"]);

    await user.click(screen.getByRole("button", { name: "Entries" }));
    expect(monthsInOrder()).toEqual(["October 2026", "June 2026"]);
  });

  it("opens a month from its name (#890)", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(screen.getByRole("button", { name: "June 2026" }));
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/finance/periods/$periodCode",
      params: { periodCode: "2026-06" },
    });
  });

  it("exports the months in words, with the entry count as a number", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(screen.getByRole("button", { name: "More options" }));
    await user.click(await screen.findByRole("menuitem", { name: "Export to Excel" }));
    await waitFor(() => expect(mocks.downloadTable).toHaveBeenCalled());
    const [exportAs, columns, rows] = mocks.downloadTable.mock.calls[0] as [
      { fileName: string },
      { label: string; read: (row: PeriodRead) => unknown }[],
      PeriodRead[],
    ];
    expect(exportAs.fileName).toBe("accounting-months");
    expect(columns.map((column) => column.label)).toEqual(["Month", "Status", "Entries"]);
    expect(rows.map((row) => columns.map((column) => column.read(row)))).toEqual(
      expect.arrayContaining([
        ["October 2026", "Open", 2],
        ["June 2026", "Closed", 4],
      ]),
    );
  });

  it("keeps only the months of the chosen status", async () => {
    const user = userEvent.setup();
    renderScreen();

    await openSelect(user, screen.getByRole("combobox", { name: "Status" }));
    await user.click(await screen.findByRole("option", { name: "Closed" }));
    expect(monthsInOrder()).toEqual(["June 2026"]);
  });

  // #585: a locked month still takes late entries, into the current month
  // (resolvePostingPeriod); only locking the current month stops posting.
  it("says what locking does to late entries, past month or current", async () => {
    mocks.usePeriods.mockReturnValue({
      data: {
        currentPeriodCode: CURRENT,
        periods: [
          { periodCode: CURRENT, status: "OPEN", lockedAt: null, entryCount: 2, rowVersion: 1 },
          { periodCode: "2026-05", status: "OPEN", lockedAt: null, entryCount: 3, rowVersion: 1 },
        ],
      },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    });
    const user = userEvent.setup();
    renderScreen();

    await closePastMonth(user);
    const past = screen.getByRole("alertdialog", { name: "Close May 2026?" });
    expect(past.textContent).toContain(
      "After closing, nothing counted in May 2026 can change. An expense you forgot still counts, but in the current month.",
    );
    expect(past.textContent).not.toMatch(/no entries can be created/);
    await user.click(within(past).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    await chooseRowAction(user, 0, "Close the month");
    // #595: an entry dated in an earlier, still-open month still posts there.
    expect(screen.getByRole("alertdialog", { name: "Close October 2026?" }).textContent).toContain(
      "Entries already counted in this month can no longer change, and entries dated this month can't count until it is opened again.",
    );
  });

  // #591: the server decides which month is current, in the workspace's time
  // zone. Here the device clock still says October while the workspace is
  // already in November.
  it("takes the current month from the server, not the device clock", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 31, 23, 30));
    mocks.usePeriods.mockReturnValue({
      data: {
        currentPeriodCode: "2026-11",
        periods: [
          { periodCode: "2026-10", status: "OPEN", lockedAt: null, entryCount: 3, rowVersion: 1 },
        ],
      },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    });
    try {
      const user = userEvent.setup();
      renderScreen();

      expect(monthsInOrder()).toEqual(["November 2026", "October 2026"]);

      await closePastMonth(user);
      const october = screen.getByRole("alertdialog", { name: "Close October 2026?" });
      expect(october.textContent).toContain("An expense you forgot still counts, but in the current month.");
      await user.click(within(october).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

      await chooseRowAction(user, 0, "Close the month");
      expect(screen.getByRole("alertdialog", { name: "Close November 2026?" }).textContent).toContain(
        "entries dated this month can't count until it is opened again",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("says what is left in each open month before it can be closed", () => {
    showPeriods([
      openMonth(CURRENT, { waitingCount: 2, receiptsMissingCount: 0 }),
      openMonth("2026-09", { waitingCount: 1, receiptsMissingCount: 3 }),
      openMonth("2026-08", { waitingCount: 0, receiptsMissingCount: 0 }),
    ]);
    renderScreen();

    const status = screen.getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[1]?.textContent);
    expect(status).toEqual([
      "OpenCurrent month · 2 to approve",
      "Open1 to approve · 3 receipts missing",
      "OpenReady to close",
    ]);
    expect(screen.getAllByRole("button", { name: "Close the month" })).toHaveLength(2);
  });

  it("never calls a month ready when the server gave no counts", () => {
    showPeriods([openMonth("2026-09")]);
    renderScreen();

    expect(screen.queryByText("Ready to close")).toBeNull();
    expect(screen.queryByText(/to approve|missing/)).toBeNull();
  });

  it("names what is unfinished, and who can undo it, before closing", async () => {
    showPeriods([openMonth("2026-09", { waitingCount: 1, receiptsMissingCount: 3 })]);
    const user = userEvent.setup();
    renderScreen();

    await closePastMonth(user);
    const dialog = screen.getByRole("alertdialog", { name: "Close September 2026?" });
    expect(dialog.textContent).toContain("3 entries are counted in it.");
    expect(dialog.textContent).toContain("Only the Director can open it again.");
    expect(within(dialog).getByText("Not finished yet: 1 to approve · 3 receipts missing.")).toBeTruthy();
    // Unfinished work warns; it never blocks.
    expect(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Close the month" }).disabled).toBe(false);
  });

  it("offers no closing button to a role that can't manage months", () => {
    showPeriods([openMonth("2026-09")]);
    renderScreen({ ...director, role: "ADMIN" });
    expect(screen.queryByRole("button", { name: "Close the month" })).toBeNull();
  });

  it("cancels lock from the overlay without dispatching", async () => {
    const user = userEvent.setup();
    renderScreen();

    await chooseRowAction(user, 0, "Close the month");
    const overlay = document.querySelector<HTMLElement>(
      '[data-slot="alert-dialog-overlay"]',
    );
    expect(overlay).not.toBeNull();
    await user.click(overlay!);

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.createCommandIntent).not.toHaveBeenCalled();
  });
});
