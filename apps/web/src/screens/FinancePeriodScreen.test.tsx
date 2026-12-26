// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PeriodDetailResponse, Role } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { isPeriodDetail } from "../finance/usePeriod.js";
import { i18n } from "../i18n/index.js";
import { FinancePeriodScreen } from "./FinancePeriodScreen.js";

const mocks = vi.hoisted(() => ({ createCommandIntent: vi.fn(), usePeriod: vi.fn(), traced: vi.fn() }));

vi.mock("@/components/ui/toast.js", () => ({ toast: { add: vi.fn() } }));
vi.mock("@tanstack/react-router", () => ({
  useParams: () => ({ periodCode: "2026-09" }),
  useRouterState: () => "/finance/periods/2026-09",
  Link: ({ to, params, search, children }: { to: string; params?: { entryId: string }; search?: Record<string, string>; children?: ReactNode }) => (
    <a href={`${to.replace("$entryId", params?.entryId ?? "")}?${new URLSearchParams(search).toString()}`}>{children}</a>
  ),
}));
vi.mock("../commands/intent.js", () => ({ createCommandIntent: mocks.createCommandIntent }));
vi.mock("../finance/usePeriod.js", async () => ({
  ...(await vi.importActual("../finance/usePeriod.js")),
  usePeriod: mocks.usePeriod,
}));
vi.mock("@/finance/money-trace/TraceLink.js", () => ({
  TraceLink: ({ figure, children }: { figure: Record<string, unknown>; children: ReactNode }) => {
    mocks.traced(figure);
    return <button type="button">{children}</button>;
  },
}));

const nadege = { principalId: "00000000-0000-4000-8000-000000000009", displayName: "Nadège Fotso", scope: "WORKSPACE" as const };

const september: PeriodDetailResponse = {
  periodCode: "2026-09",
  status: "OPEN",
  lockedAt: null,
  entryCount: 5,
  rowVersion: 3,
  currentPeriodCode: "2026-12",
  currency: "XAF",
  revenueMinor: 500_000,
  expenseMinor: 180_000,
  profitMinor: 320_000,
  categories: [
    { code: "FUEL", labelFr: "Carburant", labelEn: "Fuel", expenseMinor: 150_000, cancels: [] },
    { code: "TOLL", labelFr: "Péage", labelEn: "Toll", expenseMinor: 30_000, cancels: [] },
  ],
  readableEntryCount: 6,
  otherCurrencyEntries: 0,
  waitingCount: 0,
  receiptsMissingCount: 0,
  elsewhere: { waitingCount: 0, receiptsMissingCount: 0 },
  late: [],
  events: [],
};

const closed: Partial<PeriodDetailResponse> = {
  status: "LOCKED",
  lockedAt: "2026-10-03T09:00:00.000Z",
  events: [
    { id: "00000000-0000-4000-8000-0000000000a1", kind: "CLOSED", occurredAt: "2026-10-03T09:00:00.000Z", actor: nadege, reason: null },
  ],
};

function show(
  month: Partial<PeriodDetailResponse> = {},
  role: Role = "DIRECTOR",
  branchScope: MeContext["branchScope"] = "ALL",
) {
  mocks.usePeriod.mockReturnValue({ data: { ...september, ...month }, isPending: false, error: null, refetch: vi.fn() });
  return renderAs(role, branchScope);
}

function renderAs(role: Role, branchScope: MeContext["branchScope"] = "ALL") {
  const me: MeContext = {
    workspaceId: "00000000-0000-4000-8000-000000000001",
    principalId: "00000000-0000-4000-8000-000000000002",
    principalType: "HUMAN",
    membershipId: "00000000-0000-4000-8000-000000000003",
    displayName: "Sali Ahmadou",
    workspaceName: "Transports Ngwa",
    role,
    branchScope,
    enabledModules: ["CORE", "FINANCE"],
    enabledPresets: ["TRUCKING"],
    timezone: "Africa/Douala",
  };
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MeCtx.Provider value={me}>
        <FinancePeriodScreen />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
}

/** Where a link goes, with its search as a plain object. */
function destination(name: string | RegExp) {
  const url = new URL(screen.getByRole("link", { name }).getAttribute("href") ?? "", "http://x");
  return { path: url.pathname, ...Object.fromEntries(url.searchParams) };
}

const spaces = (text: string | null | undefined) => (text ?? "").replace(/\s/g, " ");

beforeAll(async () => {
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("one accounting month (#890)", () => {
  it("shows money in, money out, the result and where the money went", () => {
    const { container } = show();

    expect(screen.getByRole("heading", { level: 2, name: "September 2026" })).toBeTruthy();
    const result = spaces(container.querySelector("[data-slot='month-result']")?.textContent);
    expect(result).toContain("Profit320 000 FCFA");
    expect(result).toContain("Revenue500 000 FCFA");
    expect(result).toContain("Expenses180 000 FCFA");
    const spent = spaces(container.querySelector("[data-slot='month-categories']")?.textContent);
    expect(spent).toContain("Fuel150 000 FCFA");
    expect(spent).toContain("Toll30 000 FCFA");
  });

  it("opens every figure over all branches: the month is the whole company's", () => {
    show();
    const posted = { from: "2026-09-01", to: "2026-09-30", periodCode: "2026-09", branchId: "ALL" };
    expect(mocks.traced.mock.calls.map(([figure]) => figure as unknown)).toEqual(
      expect.arrayContaining([
        { of: "REVENUE", ...posted },
        { of: "EXPENSE", ...posted },
        { of: "EXPENSE", ...posted, category: "FUEL" },
      ]),
    );
  });

  it("opens the month's entries, and each thing left, on exactly those records", () => {
    show({ waitingCount: 2, receiptsMissingCount: 1 });

    const days = { path: "/finance/entries", economicFrom: "2026-09-01", economicTo: "2026-09-30", branch: "all" };
    expect(destination("See the month's 6 entries")).toEqual({
      path: "/finance/entries",
      periodCode: "2026-09",
      status: "LEDGER",
      branch: "all",
    });
    expect(destination("2 to approve")).toEqual({ ...days, status: "SUBMITTED" });
    expect(destination("1 receipt missing")).toEqual({ ...days, evidence: "MISSING" });
    expect(screen.getByRole("status").textContent).toContain("Not ready to close yet.");
  });

  it("counts what other branches have left, without a link, and says whose money it shows", () => {
    show(
      { waitingCount: 3, receiptsMissingCount: 1, elsewhere: { waitingCount: 2, receiptsMissingCount: 1 } },
      "FINANCE",
      ["00000000-0000-4000-8000-0000000000b1"],
    );
    expect(screen.getByRole("status").textContent).toContain("Not ready to close yet.");
    expect(destination("1 to approve")).toMatchObject({ status: "SUBMITTED" });
    expect(screen.getByText("2 to approve in other branches").closest("a")).toBeNull();
    expect(screen.getByText("1 receipt missing in other branches").closest("a")).toBeNull();
    expect(screen.queryByRole("link", { name: /receipt/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "Result of your branches" })).toBeTruthy();

    cleanup();
    show({ readableEntryCount: 0, categories: [] }, "FINANCE", ["00000000-0000-4000-8000-0000000000b1"]);
    expect(screen.getByText("No entry from your branches in this month.")).toBeTruthy();
  });

  it("says why a category is below zero, and opens the entries that did it", async () => {
    const entryId = "00000000-0000-4000-8000-0000000000e1";
    const repairs = { code: "REPAIRS", labelFr: "Réparations", labelEn: "Repairs", expenseMinor: -85_000 };
    const cancels = [
      { datedMonth: "2026-07", entryId },
      { datedMonth: "2026-08", entryId: null },
    ];
    show({ categories: [{ ...repairs, cancels }] });
    expect(destination("Cancels an entry from July")).toEqual({ path: `/finance/entries/${entryId}` });
    expect(destination("Cancels entries from August")).toEqual({
      path: "/finance/entries",
      economicFrom: "2026-08-01",
      economicTo: "2026-08-31",
      periodCode: "2026-09",
      category: "REPAIRS",
      branch: "all",
    });
    cleanup();

    show({ categories: [{ ...repairs, cancels: [] }] });
    expect(screen.queryByText(/^Cancels/)).toBeNull();
    cleanup();

    await i18n.changeLanguage("fr-CM");
    try {
      show({ categories: [{ ...repairs, cancels }] });
      expect(screen.getByText("Annulation d'une écriture de juillet")).toBeTruthy();
      expect(screen.getByText("Annulation d'écritures d'août")).toBeTruthy();
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  it("says nothing about late entries when there are none", () => {
    const { container } = show();
    expect(container.querySelector("[data-slot='month-entries']")?.textContent).toBe("EntriesSee the month's 6 entries");
  });

  it("writes the late line in French, before a vowel too", async () => {
    await i18n.changeLanguage("fr-CM");
    try {
      show({
        late: [
          { datedMonth: "2026-07", postedMonth: "2026-09", entryCount: 2 },
          { datedMonth: "2026-08", postedMonth: "2026-09", entryCount: 1 },
          { datedMonth: "2026-09", postedMonth: "2026-10", entryCount: 1 },
        ],
      });
      expect(screen.getByText("2 écritures tardives de juillet comptent ici")).toBeTruthy();
      expect(screen.getByText("1 écriture tardive d'août compte ici")).toBeTruthy();
      expect(screen.getByText("1 écriture tardive de ce mois compte en octobre")).toBeTruthy();
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  it("names late entries on both months, with the year only when it differs", () => {
    show({
      late: [
        { datedMonth: "2026-08", postedMonth: "2026-09", entryCount: 1 },
        { datedMonth: "2026-09", postedMonth: "2027-01", entryCount: 2 },
      ],
    });
    expect(destination("1 late entry from August counts here")).toMatchObject({
      economicFrom: "2026-08-01",
      economicTo: "2026-08-31",
      periodCode: "2026-09",
    });
    expect(destination("2 late entries from this month count in January 2027")).toMatchObject({
      economicFrom: "2026-09-01",
      periodCode: "2027-01",
    });
  });

  it("closes a month that is ready, at the version it shows", async () => {
    const submit = vi.fn(async () => ({ ok: true, outcome: { warnings: [] } }));
    mocks.createCommandIntent.mockReturnValue({ current: vi.fn(), submit });
    const user = userEvent.setup();
    show({}, "FINANCE");

    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Ready to close.");
    expect(status.textContent).toContain("Once closed, a late entry counts in the current month, marked late.");
    await user.click(screen.getByRole("button", { name: "Close the month" }));
    const dialog = screen.getByRole("alertdialog", { name: "Close September 2026?" });
    await user.click(within(dialog).getByRole("button", { name: "Close the month" }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith({ periodCode: "2026-09" }, { expectedVersion: 3 }));
  });

  it("says who closed it and when, and lets only the Director open it again", () => {
    show(closed, "FINANCE");
    expect(screen.getByRole("status").textContent).toContain("Closed by Nadège Fotso on");
    expect(screen.getByRole("status").textContent).toContain("2026");
    expect(screen.queryByRole("button", { name: /month/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "History" })).toBeNull();

    cleanup();
    show(closed, "DIRECTOR");
    expect(screen.getByRole("button", { name: "Open the month again" })).toBeTruthy();
  });

  it("keeps the whole history of a month opened again, with its reason", () => {
    show({
      events: [
        { id: "00000000-0000-4000-8000-0000000000a2", kind: "REOPENED", occurredAt: "2026-10-05T09:00:00.000Z", actor: nadege, reason: "A late receipt" },
        ...closed.events!,
      ],
    });
    const lines = screen.getAllByTestId("history-line").map((line) => line.textContent);
    expect(lines[0]).toContain("Nadège Fotso opened the month again");
    expect(lines[0]).toContain("A late receipt");
    expect(lines[1]).toContain("Nadège Fotso closed the month");
  });

  it("leaves closing the running month to the list's menu", () => {
    show({ currentPeriodCode: "2026-09" });
    expect(screen.getByRole("status").textContent).toContain("Current month.");
    expect(screen.queryByRole("button", { name: "Close the month" })).toBeNull();
  });

  it("says a month without entries has none, instead of a zero result", () => {
    show({ entryCount: 0, readableEntryCount: 0, revenueMinor: 0, expenseMinor: 0, profitMinor: 0, categories: [] });
    expect(screen.getByText("No entry is counted in this month.")).toBeTruthy();
    expect(screen.queryByText("Where the money went")).toBeNull();
  });

  it.each(["ADMIN", "CASHIER", "DRIVER", "TECHNICIAN"] as const)("refuses %s and asks the server nothing", (role) => {
    show({}, role);
    expect(screen.getByText("Your role does not allow this action.")).toBeTruthy();
    expect(screen.queryByText("September 2026")).toBeNull();
    expect(mocks.usePeriod).toHaveBeenCalledWith("2026-09", false);
  });

  it("tells a month that has no entries from a failed read", () => {
    mocks.usePeriod.mockReturnValue({ data: undefined, isPending: false, error: new Error("PERIOD_404"), refetch: vi.fn() });
    renderAs("DIRECTOR");
    expect(screen.getByText("This month has no entries yet.")).toBeTruthy();

    cleanup();
    mocks.usePeriod.mockReturnValue({ data: undefined, isPending: false, error: new Error("PERIOD_500"), refetch: vi.fn() });
    renderAs("DIRECTOR");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("checks the answer's shape before showing money", () => {
    expect(isPeriodDetail(september)).toBe(true);
    expect(isPeriodDetail({ ...september, profitMinor: "320000" })).toBe(false);
    expect(isPeriodDetail({ ...september, elsewhere: undefined })).toBe(false);
    expect(isPeriodDetail({ ...september, late: [{ datedMonth: "2026-09" }] })).toBe(false);
  });
});
