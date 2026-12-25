// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { FinancialEntryDetail } from "@routiq/contracts";
import { cleanup, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { makeSettlement } from "../test/settlements.js";
import { filledButtons, recordHeader } from "../test/record.js";
import { FinanceEntryDetailScreen } from "./FinanceEntryDetailScreen.js";

const AUTHOR_ID = "00000000-0000-4000-8000-00000000a001";
const OTHER_ID = "00000000-0000-4000-8000-00000000a002";
const ENTRY_ID = "00000000-0000-4000-8000-000000000060";
const BRANCH_ID = "00000000-0000-4000-8000-000000000070";

const mocks = vi.hoisted(() => ({
  me: vi.fn(),
  entry: vi.fn(),
  navigate: vi.fn(),
  submit: vi.fn(),
  search: { current: {} as { tab?: "receipt" | "history" } },
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useParams: () => ({ entryId: "00000000-0000-4000-8000-000000000060" }),
  useSearch: () => mocks.search.current,
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location: { pathname: "/finance/entries/e1" } }),
  Link: ({ children, to: _to, params: _params, search: _search, ...props }: Record<string, unknown> & { children?: unknown }) =>
    createElement("a", props, children as never),
}));
vi.mock("@/auth/me.js", () => ({ useMeContext: mocks.me }));
vi.mock("../commands/instance.js", async () => {
  const { CommandStatusStore } = await import("../commands/store.js");
  return { commandStatusStore: new CommandStatusStore(), commandClient: { submit: mocks.submit } };
});
vi.mock("@/finance/useEntry.js", () => ({ useEntry: mocks.entry }));
vi.mock("@/components/record-history-sheet.js", () => ({
  RecordHistorySheet: () => null,
  RecordHistory: () => <div data-testid="history-tab" />,
  LatestHistory: () => <section data-testid="latest-history" />,
}));
vi.mock("@/shell/BranchScopeNotices.js", () => ({ OtherBranchNotice: () => null }));
vi.mock("../reference/asset-registration.js", () => ({
  useAssetRegistrationReference: () => ({
    data: { assetClasses: [], branches: [{ id: BRANCH_ID, code: "DLA", name: "Douala" }] },
    isPending: false,
    isError: false,
  }),
}));
vi.mock("../categories/useCategories.js", () => ({
  useCategories: () => ({
    data: [{ code: "FUEL", labelFr: "Carburant", labelEn: "Fuel" }],
    isPending: false,
    isError: false,
  }),
}));
vi.mock("../assets/useAssetOptions.js", () => ({ useAssetOptions: () => [] }));

function entry(overrides: Partial<FinancialEntryDetail> = {}): FinancialEntryDetail {
  return {
    id: ENTRY_ID,
    entryNumber: "DLA-2026-00012",
    direction: "EXPENSE",
    status: "SUBMITTED",
    category: { code: "FUEL", labelFr: "Carburant", labelEn: "Fuel", layer: "DIRECT" },
    amountMinor: 145_000,
    currency: "XAF",
    economicDate: "2026-09-12",
    postingPeriodCode: null,
    isLatePosting: false,
    branchId: BRANCH_ID,
    counterpartyName: null,
    paymentMethod: "CASH",
    estimateStatus: "ACTUAL",
    postedAt: null,
    rowVersion: 2,
    reversesEntryId: null,
    recordedBy: { principalId: AUTHOR_ID, displayName: "Amina", scope: "WORKSPACE" },
    evidence: { state: "NOT_SUPPLIED", artifactCount: 0 },
    litres: null,
    litresAboveTank: null,
    assetShareMinor: null,
    assetLinks: null,
    description: null,
    paymentReference: null,
    sourceReference: null,
    rejectedReason: null,
    rejection: null,
    reversedByEntryId: null,
    postings: [
      {
        lineNo: 1,
        amountMinor: 145_000,
        assetId: null,
        assetCode: null,
        assetAttribution: "DIRECT",
        activityId: null,
        workOrderId: null,
        category: { code: "FUEL", labelFr: "Carburant", labelEn: "Fuel" },
      },
    ],
    evidenceFiles: [],
    cancellation: null,
    directionDecides: false,
    approver: null,
    links: { activityId: null, activityNumber: null, workOrderId: null, workOrderAssetId: null, workOrderDescription: null },
    ...overrides,
  };
}

function signedIn(principalId: string, role: "DRIVER" | "ADMIN" | "CASHIER" | "FINANCE" = "DRIVER") {
  mocks.me.mockReturnValue({ principalId, role, enabledModules: ["CORE", "FINANCE"] });
}

function showing(data: FinancialEntryDetail) {
  mocks.entry.mockReturnValue({ isPending: false, isError: false, data, refetch: vi.fn() });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FinanceEntryDetailScreen />
    </QueryClientProvider>,
  );
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.search.current = {};
});

afterEach(() => {
  cleanup();
});

// #542: Finance opened an entry above its band and found no Approve or Reject,
// and no reason why.
describe("an entry above the viewer's approval band", () => {
  it("says the Director decides instead of offering Approve and Reject", () => {
    signedIn(OTHER_ID, "FINANCE");
    showing(entry({ amountMinor: 1_450_000, directionDecides: true, approver: "DIRECTION_APPROVES" }));
    expect(screen.queryByRole("button", { name: /^Approve/ })).toBeNull();
    expect(screen.getByText("This is above the amount you can approve: the Director decides.")).toBeTruthy();
  });

  it("says nothing of the kind inside the band", () => {
    signedIn(OTHER_ID, "FINANCE");
    showing(entry({ directionDecides: false, approver: "FINANCE_APPROVES" }));
    expect(screen.getByRole("button", { name: /^Approve/ })).toBeTruthy();
    expect(screen.queryByText("This is above the amount you can approve: the Director decides.")).toBeNull();
  });
});

describe("the litres of a fuel expense (#766)", () => {
  const fuel = { code: "FUEL", labelFr: "Carburant", labelEn: "Fuel", layer: "DIRECT" as const };
  const facts = () => document.body.textContent;

  it("shows the litres recorded", () => {
    signedIn(OTHER_ID, "FINANCE");
    showing(entry({ category: fuel, litres: 350 }));
    expect(facts()).toMatch(/Litres\s*350\sL/);
  });

  it("says an old fuel entry has none recorded, and never mentions litres on another cost", () => {
    signedIn(OTHER_ID, "FINANCE");
    showing(entry({ category: fuel, status: "POSTED" }));
    expect(facts()).toContain("LitresNot recorded");
    cleanup();
    showing(entry({ category: { ...fuel, code: "REPAIRS", labelFr: "Réparations", labelEn: "Repairs" } }));
    expect(facts()).not.toMatch(/Litres/i);
  });

  it("tells whoever decides that the litres are more than the tank holds", () => {
    signedIn(OTHER_ID, "FINANCE");
    showing(entry({ category: fuel, litres: 450, litresAboveTank: 400, approver: "FINANCE_APPROVES" }));
    expect(statusBlock()!.textContent).toMatch(/450\sL is more than the tank holds \(400\sL\)\./);
  });
});

describe("Edit on the finance entry detail", () => {
  it("is offered to the author while the entry waits, and opens the pre-filled form in a dialog", async () => {
    signedIn(AUTHOR_ID);
    showing(entry());

    await userEvent.click(screen.getByRole("button", { name: "Edit" }));

    const dialog = await screen.findByRole("dialog", { name: "Edit entry DLA-2026-00012" });
    // A form opens in a dialog; the side panel is for reading (ADR-0018).
    expect(dialog.dataset.side).toBe("center");
    expect((within(dialog).getByLabelText("Amount") as HTMLInputElement).value).toMatch(
      /^145\s?000$/,
    );
  });

  it("is not offered to anyone else, an admin included", () => {
    signedIn(OTHER_ID, "ADMIN");
    showing(entry());
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("is not offered once the entry is decided", () => {
    signedIn(AUTHOR_ID);
    showing(entry({ status: "REJECTED", rejectedReason: "doublon" }));
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  // #572: a driver records expenses only, so their pending revenue entry
  // offers no edit; the server refuses the save with ROLE_FORBIDDEN too.
  it("is not offered to a driver on their own pending revenue entry", () => {
    signedIn(AUTHOR_ID);
    showing(entry({ direction: "REVENUE" }));
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("is offered to a cashier on their own pending revenue entry", () => {
    signedIn(AUTHOR_ID, "CASHIER");
    showing(entry({ direction: "REVENUE" }));
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
  });

  it("is not offered for a split entry the single-line form cannot write back", () => {
    signedIn(AUTHOR_ID);
    const line = entry().postings[0]!;
    showing(
      entry({
        postings: [
          { ...line, amountMinor: 100_000 },
          { ...line, lineNo: 2, amountMinor: 45_000 },
        ],
      }),
    );
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });
});

describe("Cancel entry on a work-order cost, as Finance (#559)", () => {
  const WORK_ORDER_ID = "00000000-0000-4000-8000-00000000d001";
  const ASSET_ID = "00000000-0000-4000-8000-0000000000a1";
  const workOrderCost = () =>
    entry({
      status: "POSTED",
      links: { activityId: null, activityNumber: null, workOrderId: WORK_ORDER_ID, workOrderAssetId: ASSET_ID, workOrderDescription: "Brake pads front axle" },
    });

  it("cancels for wrong details, then offers the work order, never Record again", async () => {
    mocks.submit.mockResolvedValue({
      ok: true,
      outcome: { commandId: "c1", recordId: "r1", rowVersion: 1, recordStatus: "POSTED", warnings: [], idempotentReplay: false },
    });
    signedIn(OTHER_ID, "FINANCE");
    showing(workOrderCost());
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Cancel entry" }));
    const form = await screen.findByRole("dialog", { name: "Cancel entry" });
    await user.click(within(form).getByRole("radio", { name: "Wrong details, to record again" }));
    await user.click(within(form).getByRole("button", { name: "Cancel entry" }));

    await screen.findByText(/Ask the Director, the Administrator or the work order's technician/);
    expect(screen.queryByRole("button", { name: "Record again" })).toBeNull();
    expect(mocks.submit).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Open the work order" }));
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/assets/$assetId/maintenance",
      params: { assetId: ASSET_ID },
      search: { panel: `work_order:${WORK_ORDER_ID}` },
    });
  });
});

function statusBlock(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-slot="status-block"]');
}

describe("a refused entry", () => {
  const refused = (overrides: Partial<FinancialEntryDetail> = {}) =>
    entry({
      status: "REJECTED",
      rejectedReason: "No truck on the receipt",
      rejection: {
        by: { principalId: OTHER_ID, displayName: "Nadège", scope: "WORKSPACE" },
        at: "2026-09-13T09:00:00.000Z",
        recordedAgain: null,
      },
      ...overrides,
    });

  it("tells its author who refused it and why, and opens the same expense filled in", async () => {
    signedIn(AUTHOR_ID);
    showing(refused());

    const block = statusBlock() as HTMLElement;
    expect(block.textContent).toContain("Rejected by Nadège");
    expect(block.textContent).toContain("Reason: “No truck on the receipt”. It is not counted.");
    expect(block.textContent).toContain("If the money was really spent, record it again with what was missing.");

    await userEvent.click(within(block).getByRole("button", { name: "Record again" }));
    const form = await screen.findByRole("dialog");
    expect((within(form).getByLabelText("Amount") as HTMLInputElement).value).toMatch(/^145\s?000$/);
  });

  it.each(["FINANCE", "ADMIN"] as const)("leaves recording it again to its author (%s)", (role) => {
    signedIn(OTHER_ID, role);
    showing(refused());
    expect(statusBlock()?.textContent).toContain("Rejected by Nadège");
    expect(statusBlock()?.textContent).not.toContain("record it again");
    expect(screen.queryByRole("button", { name: "Record again" })).toBeNull();
  });

  it("points to the new entry once it was recorded again, and asks for nothing more", () => {
    signedIn(AUTHOR_ID);
    const base = refused().rejection!;
    showing(
      refused({
        rejection: {
          ...base,
          recordedAgain: { entryId: "00000000-0000-4000-8000-000000000061", entryNumber: "DLA-2026-00013" },
        },
      }),
    );
    expect(statusBlock()?.textContent).toContain("The same amount was recorded again: DLA-2026-00013");
    expect(screen.queryByRole("button", { name: "Record again" })).toBeNull();
  });

  it("offers a driver no revenue entry to record again", () => {
    signedIn(AUTHOR_ID);
    showing(refused({ direction: "REVENUE" }));
    expect(screen.queryByRole("button", { name: "Record again" })).toBeNull();
  });
});

describe("the money entry as a record page (#662)", () => {
  it("titles the page with what the money was for, its status beside it, and one facts line with the number", () => {
    signedIn(OTHER_ID, "FINANCE");
    showing(entry({ postings: [{ ...entry().postings[0]!, assetId: "00000000-0000-4000-8000-0000000000a1", assetCode: "VH003" }] }));

    const header = recordHeader();
    expect(within(header).getByRole("heading", { level: 1 }).textContent).toBe("Fuel");
    expect(within(header).getByText("To approve")).toBeTruthy();
    const facts = header.querySelector('[data-slot="record-facts"]')?.textContent ?? "";
    expect(facts).toBe("DLA-2026-00012·Expense·VH003·Recorded by Amina");
  });

  it("moves Approve and Reject into the status block, which says who decides", () => {
    signedIn(OTHER_ID, "FINANCE");
    showing(entry({ approver: "FINANCE_APPROVES" }));

    const block = statusBlock() as HTMLElement;
    expect(block.textContent).toContain("For you to approve");
    expect(block.textContent).toContain("Finance decides.");
    expect(within(block).getByRole("button", { name: "Approve entry" })).toBeTruthy();
    expect(within(block).getByRole("button", { name: "Reject entry" })).toBeTruthy();
    // Nothing is left under the content: the decision is only in the block.
    expect(screen.getAllByRole("button", { name: "Approve entry" })).toHaveLength(1);
    expect(filledButtons(recordHeader()).length).toBeLessThanOrEqual(1);
  });

  it("tells the author who decides, with no decision of their own", () => {
    signedIn(AUTHOR_ID);
    showing(entry({ approver: "DIRECTION_APPROVES" }));

    const block = statusBlock() as HTMLElement;
    expect(block.textContent).toContain("To approve");
    expect(block.textContent).toContain("The Director decides.");
    expect(within(block).queryByRole("button")).toBeNull();
  });

  it("says why a rejected entry was rejected", () => {
    signedIn(AUTHOR_ID);
    showing(entry({ status: "REJECTED", rejectedReason: "doublon" }));
    expect(statusBlock()?.textContent).toContain("Rejected. Reason: “doublon”.");
  });

  it("asks for the missing receipt on a posted entry, with Attach receipt in the block", async () => {
    signedIn(AUTHOR_ID);
    showing(entry({ status: "POSTED", postingPeriodCode: "2026-09", postedAt: "2026-09-12T10:00:00.000Z" }));

    expect(screen.getByText("September 2026")).toBeTruthy();
    const block = statusBlock() as HTMLElement;
    expect(block.textContent).toContain("No receipt yet. Waiting on Amina to attach the receipt.");
    await userEvent.click(within(block).getByRole("button", { name: "Attach receipt" }));
    expect(await screen.findByRole("dialog", { name: /Attach receipt/ })).toBeTruthy();
    expect(within(recordHeader()).queryByRole("button", { name: "Attach receipt" })).toBeNull();
  });

  it("has no status block once a posted entry has its receipt", () => {
    signedIn(OTHER_ID, "FINANCE");
    showing(entry({ status: "POSTED", evidence: { state: "SUPPLIED", artifactCount: 1 } }));
    expect(statusBlock()).toBeNull();
  });

  it("takes a receipt found later on an entry that expects none, without asking for it", async () => {
    signedIn(OTHER_ID, "FINANCE");
    mocks.search.current = { tab: "receipt" };
    showing(entry({ status: "POSTED", evidence: { state: "NOT_EXPECTED", artifactCount: 0 } }));

    expect(statusBlock()).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Attach receipt" }));
    expect(await screen.findByRole("dialog", { name: /Attach receipt/ })).toBeTruthy();
    cleanup();

    // A driver adds one to their own entries only.
    signedIn(OTHER_ID);
    showing(entry({ status: "POSTED", evidence: { state: "NOT_EXPECTED", artifactCount: 0 } }));
    expect(screen.queryByRole("button", { name: "Attach receipt" })).toBeNull();
  });

  it("has the tabs Overview, Receipt and History, and keeps the open one in the address", async () => {
    signedIn(OTHER_ID, "FINANCE");
    showing(entry());

    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Overview", "Receipt0", "History"]);
    await userEvent.click(screen.getByRole("tab", { name: /Receipt/ }));
    const call = mocks.navigate.mock.calls.at(-1)?.[0] as {
      to: string;
      search: (previous: Record<string, unknown>) => Record<string, unknown>;
    };
    expect(call.to).toBe(".");
    expect(call.search({ reverse: undefined })).toEqual({ reverse: undefined, tab: "receipt" });
  });

  it("shows the trail on History, never as a button", () => {
    signedIn(OTHER_ID, "FINANCE");
    mocks.search.current = { tab: "history" };
    showing(entry());
    expect(screen.getByTestId("history-tab")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
  });

  it("groups the Overview like the form, with Not recorded and Add for the author while it waits", async () => {
    signedIn(AUTHOR_ID);
    showing(entry());

    const titles = [...document.querySelectorAll("[data-slot='card-title']")].map((node) => node.textContent);
    expect(titles).toEqual(["What", "Who and how much", "Receipt"]);
    expect(screen.getByText("Description").nextElementSibling?.textContent).toBe("Not recordedAdd");
    expect(screen.getByText("Paid to / from").nextElementSibling?.textContent).toBe("Not recordedAdd");
    await userEvent.click(within(screen.getByText("Description").nextElementSibling as HTMLElement).getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("dialog", { name: "Edit entry DLA-2026-00012" })).toBeTruthy();
  });

  it("says Not recorded without Add to a reader who may not fill it", () => {
    signedIn(OTHER_ID, "FINANCE");
    showing(entry());
    expect(screen.getByText("Description").nextElementSibling?.textContent).toBe("Not recorded");
  });

  it("puts the amount, the links and the latest history in the context column", () => {
    signedIn(OTHER_ID, "FINANCE");
    showing(entry());

    const aside = screen.getByRole("complementary", { name: "About this record" });
    expect(within(aside).getByText(/145[,\s\u202f]?000/)).toBeTruthy();
    expect(within(aside).getByText("After approval")).toBeTruthy();
    expect(within(aside).getByText("Not linked to another record.")).toBeTruthy();
    expect(within(aside).getByTestId("latest-history")).toBeTruthy();
  });

  it("keeps Edit and Cancel entry in the header, never as full-width buttons under the content", () => {
    signedIn(AUTHOR_ID);
    showing(entry());
    const edit = within(recordHeader()).getByRole("button", { name: "Edit" });
    expect(edit.className).not.toContain("w-full");
    for (const button of screen.getAllByRole("button")) {
      expect(button.className, button.textContent ?? "").not.toMatch(/(^|\s)w-full(\s|$)/);
    }
  });
});

// An entry outside the viewer's branches answers 404: say so, as the vehicle page does, with nothing to retry.
describe("an entry the viewer may not open", () => {
  function failing(message: string) {
    signedIn(OTHER_ID, "CASHIER");
    mocks.entry.mockReturnValue({ isPending: false, isError: true, error: new Error(message), data: undefined, refetch: vi.fn() });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FinanceEntryDetailScreen />
      </QueryClientProvider>,
    );
  }

  it("says it does not exist or is outside the viewer's branches, with no retry", () => {
    failing("ENTRY_404");
    expect(screen.getByText("This entry does not exist or is outside your branches.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("still offers a retry when the read failed for another reason", () => {
    failing("ENTRY_500");
    expect(screen.queryByText("This entry does not exist or is outside your branches.")).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("an expense that is still owed", () => {
  it("makes the payment the one main action for whoever may pay it", async () => {
    signedIn(OTHER_ID, "CASHIER");
    showing(entry({ status: "POSTED", evidence: { state: "SUPPLIED", artifactCount: 1 }, settlement: makeSettlement() }));
    expect(filledButtons(document.body).map((button) => button.textContent)).toEqual([expect.stringMatching(/^Give 35\s000\sFCFA$/)]);
    expect(screen.getAllByRole("button", { name: /^Give 35.000.FCFA$/ })).toHaveLength(1);
    await userEvent.setup().click(screen.getByRole("button", { name: /^Give 35.000.FCFA$/ }));
    expect(await screen.findByRole("button", { name: "Cash given" })).toBeTruthy();
  });

  it("offers no payment to a reader who may not make it", () => {
    signedIn(OTHER_ID, "FINANCE");
    showing(entry({ status: "POSTED", evidence: { state: "SUPPLIED", artifactCount: 1 }, settlement: makeSettlement({ canPay: false }) }));
    expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
  });
});
