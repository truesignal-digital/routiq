// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { canApproveEntries } from "../finance/permissions.js";
import { i18n } from "../i18n/index.js";
import { exportedFile } from "../test/exported-file.js";
import { WaitingApprovals } from "./WaitingApprovals.js";

const mocks = vi.hoisted(() => ({
  createCommandIntent: vi.fn(),
  useApprovals: vi.fn(),
  toastAdd: vi.fn(),
}));

vi.mock("@/components/ui/toast.js", () => ({
  toast: { add: mocks.toastAdd },
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
}));

vi.mock("../commands/intent.js", () => ({
  createCommandIntent: mocks.createCommandIntent,
}));

vi.mock("../finance/useApprovals.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../finance/useApprovals.js")>()),
  useApprovals: mocks.useApprovals,
}));

const sessionIdentity = { username: "amina", workspaceSlug: "sotrafret" };

const approver: MeContext = {
  workspaceId: "00000000-0000-4000-8000-000000000001",
  principalId: "00000000-0000-4000-8000-000000000002",
  principalType: "HUMAN",
  membershipId: "00000000-0000-4000-8000-000000000003",
  displayName: "Sali Ahmadou",
  workspaceName: "Transports Ngwa",
  role: "FINANCE",
  branchScope: "ALL",
  enabledModules: ["CORE", "FINANCE"],
  enabledPresets: ["TRUCKING", "PASSENGER_TRANSPORT"],
  timezone: "Africa/Douala",
};

const approvalEntries = [
  {
    id: "00000000-0000-4000-8000-000000000010",
    entryNumber: "FIN-001",
    direction: "EXPENSE",
    status: "SUBMITTED",
    category: { code: "FUEL", labelFr: "Carburant", labelEn: "Fuel" },
    amountMinor: 1000,
    currency: "XAF",
    economicDate: "2026-07-01",
    postingPeriodCode: null,
    isLatePosting: false,
    branchId: "00000000-0000-4000-8000-000000000020",
    assetCodes: [],
    counterpartyName: null,
    paymentMethod: "CASH",
    estimateStatus: "ACTUAL",
    postedAt: null,
    rowVersion: 1,
    submittedByPrincipalId: "00000000-0000-4000-8000-000000000030",
    recordedBy: { principalId: "00000000-0000-4000-8000-000000000030", displayName: "Sali", scope: "WORKSPACE" },
    submittedAt: "2026-07-01T10:00:00.000Z",
  },
  {
    id: "00000000-0000-4000-8000-000000000011",
    entryNumber: "FIN-002",
    direction: "EXPENSE",
    status: "SUBMITTED",
    category: { code: "TOLLS", labelFr: "Péages", labelEn: "Tolls" },
    amountMinor: 500,
    currency: "XAF",
    economicDate: "2026-07-02",
    postingPeriodCode: null,
    isLatePosting: false,
    branchId: "00000000-0000-4000-8000-000000000020",
    assetCodes: [],
    counterpartyName: null,
    paymentMethod: "CASH",
    estimateStatus: "ACTUAL",
    postedAt: null,
    rowVersion: 2,
    submittedByPrincipalId: "00000000-0000-4000-8000-000000000031",
    recordedBy: { principalId: "00000000-0000-4000-8000-000000000031", displayName: "Hervé", scope: "WORKSPACE" },
    submittedAt: "2026-07-02T10:00:00.000Z",
  },
];

function renderScreen(screenNode: ReactNode, client = new QueryClient()) {
  return render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(MeCtx.Provider, { value: approver }, screenNode),
    ),
  );
}

/** Records every key handed to `invalidateQueries` on a real client. */
function recordingClient(): { client: QueryClient; keys: unknown[][] } {
  const client = new QueryClient();
  const keys: unknown[][] = [];
  const original = client.invalidateQueries.bind(client);
  client.invalidateQueries = ((filters?: { queryKey?: unknown[] }) => {
    if (filters?.queryKey !== undefined) keys.push(filters.queryKey);
    return original(filters);
  }) as QueryClient["invalidateQueries"];
  return { client, keys };
}

function mockApprovals() {
  mocks.useApprovals.mockReturnValue({
    data: {
      pages: [
        {
          entries: approvalEntries,
          nextCursor: null,
          total: approvalEntries.length,
        },
      ],
    },
    isPending: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  });
}

function successfulIntentRecorder(submissionOrder: string[]) {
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
}

/** Press a decision on a row: the buttons sit on the row itself (#314). */
async function chooseRowAction(
  user: ReturnType<typeof userEvent.setup>,
  rowIndex: number,
  name: string,
) {
  await user.click(screen.getAllByRole("button", { name: new RegExp(`^${name} FIN-`) })[rowIndex]!);
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

beforeEach(() => {
  vi.clearAllMocks();
  mockApprovals();
  sessionStore.save({
    ...sessionIdentity,
    token: "token",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
});

afterEach(() => {
  sessionStore.logout(sessionIdentity);
  cleanup();
});

describe("finance approval command routing", () => {
  it("dispatches approve then reject through their distinct commands and toasts approval success", async () => {
    expect(canApproveEntries(approver.role, approver.enabledModules)).toBe(true);

    const submissionOrder: string[] = [];
    successfulIntentRecorder(submissionOrder);
    const user = userEvent.setup();
    renderScreen(createElement(WaitingApprovals));

    // Approve is one tap: the row's button sends the command, no dialog first.
    await chooseRowAction(user, 0, "Approve entry");
    await waitFor(() => expect(submissionOrder).toEqual(["approve-entry"]));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.toastAdd).toHaveBeenCalledWith({
      type: "success",
      title: "Entry approved. It is now counted.",
    });

    // Both rows are still in the queue: ADR-0001 leaves removal to the server's
    // next answer rather than crossing the approved row off locally.
    await chooseRowAction(user, 0, "Reject entry");
    await user.type(screen.getByRole("textbox", { name: "Rejection reason" }), "Duplicate entry");
    await user.click(screen.getByRole("button", { name: "Reject entry" }));

    await waitFor(() =>
      expect(submissionOrder).toEqual(["approve-entry", "reject-entry"]),
    );
  });

  it("leaves the approver's own submission out of their waiting view", () => {
    // role-config: the maker guard. FIN-002 was submitted by principal …031;
    // rewriting the first row's submitter makes FIN-001 the approver's own.
    const own = [
      { ...approvalEntries[0]!, submittedByPrincipalId: approver.principalId },
      approvalEntries[1]!,
    ];
    mocks.useApprovals.mockReturnValue({
      data: { pages: [{ entries: own, nextCursor: null, total: own.length }] },
      isPending: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });

    renderScreen(createElement(WaitingApprovals));

    expect(screen.getAllByRole("button", { name: /^Approve entry FIN-/ }).map((button) => button.getAttribute("aria-label"))).toEqual([
      "Approve entry FIN-002",
    ]);
    expect(screen.getAllByRole("button", { name: /^Reject entry FIN-/ })).toHaveLength(1);
  });

  it("leaves an entry above the approver's band out of their waiting view", () => {
    // ADR-0009: Finance decides up to its band; the read flags the rest.
    const above = [
      { ...approvalEntries[0]!, directionDecides: true },
      approvalEntries[1]!,
    ];
    mocks.useApprovals.mockReturnValue({
      data: { pages: [{ entries: above, nextCursor: null, total: above.length }] },
      isPending: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });

    renderScreen(createElement(WaitingApprovals));

    expect(screen.getAllByRole("button", { name: /^Approve entry FIN-/ }).map((button) => button.getAttribute("aria-label"))).toEqual([
      "Approve entry FIN-002",
    ]);
  });

  it("says on the row what is missing, so the approver need not open it", () => {
    const rows = [
      { ...approvalEntries[0]!, evidence: { state: "NOT_SUPPLIED", artifactCount: 0 }, reversesEntryId: null },
      { ...approvalEntries[1]!, evidence: { state: "SUPPLIED", artifactCount: 1 }, reversesEntryId: null },
    ];
    mocks.useApprovals.mockReturnValue({
      data: { pages: [{ entries: rows, nextCursor: null, total: rows.length }] },
      isPending: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });

    renderScreen(createElement(WaitingApprovals));

    const row = (number: string) =>
      within(screen.getByRole("button", { name: `Approve entry ${number}` }).closest("tr")!);
    expect(row("FIN-001").getByText("No receipt").closest("[data-slot='missing-receipt']")).toBeTruthy();
    expect(row("FIN-001").getByText("Recorded by Sali")).toBeTruthy();
    expect(row("FIN-002").queryByText("No receipt")).toBeNull();
    expect(row("FIN-002").getByText("Receipt attached")).toBeTruthy();
  });

  it("asks before approving money without a receipt, and names the entry in the question", async () => {
    const row = { ...approvalEntries[0]!, evidence: { state: "NOT_SUPPLIED", artifactCount: 0 }, reversesEntryId: null };
    mocks.useApprovals.mockReturnValue({
      data: { pages: [{ entries: [row], nextCursor: null, total: 1 }] },
      isPending: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });
    const submissionOrder: string[] = [];
    successfulIntentRecorder(submissionOrder);
    const user = userEvent.setup();
    renderScreen(createElement(WaitingApprovals));

    await chooseRowAction(user, 0, "Approve entry");
    const question = screen.getByRole("dialog", { name: /^Approve 1.000.FCFA without a receipt\?$/ });
    expect(question.textContent).toContain("Recorded by Sali");
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(submissionOrder).toEqual([]);

    await chooseRowAction(user, 0, "Approve entry");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve entry" }));
    await waitFor(() => expect(submissionOrder).toEqual(["approve-entry"]));
  });

  it("sends the chosen order to the queue read", async () => {
    const user = userEvent.setup();
    renderScreen(createElement(WaitingApprovals));

    await user.click(screen.getByRole("button", { name: /Amount/ }));

    expect(mocks.useApprovals).toHaveBeenLastCalledWith(true, {
      sort: "amount:desc",
    });
  });

  it("invalidates only the money reads an approval changes, never the whole workspace", async () => {
    successfulIntentRecorder([]);
    const { client, keys } = recordingClient();
    const user = userEvent.setup();
    renderScreen(createElement(WaitingApprovals), client);

    await chooseRowAction(user, 0, "Approve entry");

    await waitFor(() => expect(keys.length).toBe(3));
    expect(keys).toEqual([
      ["ws", "sotrafret", "finance"],
      ["ws", "sotrafret", "dashboard"],
      ["ws", "sotrafret", "attention"],
    ]);
  });

  it("keeps reject submit disabled while the reason is empty", async () => {
    const user = userEvent.setup();
    renderScreen(createElement(WaitingApprovals));

    await chooseRowAction(user, 0, "Reject entry");

    expect(
      (screen.getByRole("button", { name: "Reject entry" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("closes on cancel without dispatching a command", async () => {
    const user = userEvent.setup();
    renderScreen(createElement(WaitingApprovals));

    await chooseRowAction(user, 0, "Reject entry");
    const dialog = screen.getByRole("dialog", { name: "Reject entry" });
    const submit = within(dialog).getByRole("button", { name: "Reject entry" });
    expect(within(submit.parentElement!).getAllByRole("button").map((button) => button.textContent))
      .toEqual(["Cancel", "Reject entry"]);
    // The queue row has no description: its category names the entry (#515).
    const described = document.getElementById(dialog.getAttribute("aria-describedby") ?? "");
    expect(described?.textContent).toMatch(/^FIN-001 · Fuel · .*Your reason is shown to Sali, who can record it again\./);

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).toBeNull(),
    );
    expect(mocks.createCommandIntent).not.toHaveBeenCalled();
  });

  it("exports only what the viewer may decide, from every page, with words for ids", async () => {
    const [fuel, tolls] = approvalEntries;
    const own = { ...tolls, id: "00000000-0000-4000-8000-000000000012", submittedByPrincipalId: approver.principalId, amountMinor: 777 };
    const aboveBand = { ...tolls, id: "00000000-0000-4000-8000-000000000013", directionDecides: true, amountMinor: 9_000_000 };
    const first = { entries: [fuel, own], nextCursor: "next", total: 4 };
    const second = { entries: [aboveBand, tolls], nextCursor: null, total: 4 };
    mocks.useApprovals.mockReturnValue({
      data: { pages: [first] },
      isPending: false,
      isError: false,
      hasNextPage: true,
      isFetchingNextPage: false,
      fetchNextPage: () => Promise.resolve({ data: { pages: [first, second] }, hasNextPage: false, isError: false }),
      refetch: vi.fn(),
    });
    renderScreen(createElement(WaitingApprovals));
    const { headings, rows } = await exportedFile(userEvent.setup());
    expect(rows.map((row) => row[headings.indexOf("Amount")])).toEqual([1000, 500]);
    expect(rows[0]).toContain("Fuel");
    expect(rows.flat().filter((cell) => /^[0-9a-f]{8}-/.test(String(cell)))).toEqual([]);
  });
});
