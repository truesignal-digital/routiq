// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  recordExpensePayload,
  reverseEntryPayload,
  updatePendingEntryPayload,
  type FinancialEntryDetail,
  type NextStepResponse,
} from "@routiq/contracts";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { todayLocal } from "../lib/local-time.js";
import { MeCtx } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import type { CommandClient, SubmitResult } from "../commands/client.js";
import { i18n } from "../i18n/index.js";
import { ApproveEntryForm, RejectEntryForm, ReverseEntryForm } from "./EntryDecisionForms.js";
import { RecordEntryForm, type RecordEntryFormProps } from "./RecordEntryForm.js";
import { supplierRow } from "../test/supplier.js";
import { asset } from "../vehicle/test/fixtures.js";

const mocks = vi.hoisted(() => ({
  toastAdd: vi.fn(),
  useAssetRegistrationReference: vi.fn(),
  useCategories: vi.fn(),
  useAssets: vi.fn(),
  usePeriods: vi.fn(),
  useActivities: vi.fn(),
}));

vi.mock("@/components/ui/toast.js", () => ({ toast: { add: mocks.toastAdd } }));
vi.mock("../reference/asset-registration.js", () => ({
  useAssetRegistrationReference: mocks.useAssetRegistrationReference,
}));
vi.mock("../categories/useCategories.js", () => ({ useCategories: mocks.useCategories }));
vi.mock("../assets/useAssets.js", () => ({ useAssets: mocks.useAssets }));
vi.mock("../activities/useActivities.js", () => ({ useActivities: mocks.useActivities }));
vi.mock("./usePeriods.js", async (original) => ({
  ...(await original<typeof import("./usePeriods.js")>()),
  usePeriods: mocks.usePeriods,
}));

const ASSET_ID = "00000000-0000-4000-8000-000000000030";
const WORK_ORDER_ID = "00000000-0000-4000-8000-000000000040";
const ACTIVITY_ID = "00000000-0000-4000-8000-000000000050";
const ENTRY_ID = "00000000-0000-4000-8000-000000000060";
const sessionIdentity = { username: "amina", workspaceSlug: "sotrafret" };

type Seen = { name: string; payload: unknown; envelope: { expectedVersion?: number; sourceArtifactIds?: string[] } };

function recordingClient(result: SubmitResult): CommandClient & { seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    seen,
    submit: async (submission) => {
      seen.push(submission as Seen);
      return result;
    },
  };
}

const posted: SubmitResult = {
  ok: true,
  outcome: {
    commandId: "c1",
    recordId: "e1",
    rowVersion: 1,
    recordStatus: "POSTED",
    warnings: [],
    idempotentReplay: false,
  },
};

function inPanel(node: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <Sheet open>
        <SheetContent>{node}</SheetContent>
      </Sheet>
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
  mocks.usePeriods.mockReturnValue({ data: undefined });
  sessionStore.save({
    ...sessionIdentity,
    token: "token",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  mocks.useAssetRegistrationReference.mockReturnValue({
    data: {
      assetClasses: [],
      branches: [
        { code: "DLA", name: "Douala" },
        { code: "YDE", name: "Yaoundé" },
      ],
    },
    isPending: false,
    isError: false,
  });
  mocks.useCategories.mockReturnValue({
    data: [
      { code: "FUEL", labelFr: "Carburant", labelEn: "Fuel" },
      { code: "REPAIRS", labelFr: "Réparations", labelEn: "Repairs" },
      { code: "TOLLS", labelFr: "Péages", labelEn: "Tolls" },
      { code: "TYRES", labelFr: "Pneus", labelEn: "Tyres" },
      { code: "FINES", labelFr: "Amendes", labelEn: "Fines" },
    ],
    isPending: false,
    isError: false,
  });
  mocks.useAssets.mockReturnValue({
    data: {
      pages: [
        {
          items: [
            {
              id: ASSET_ID,
              assetCode: "DLA-T-001",
              registrationNumber: "LT 123 AB",
              manufacturer: "Mercedes",
              model: "Actros",
              lifecycleStatus: "IN_SERVICE",
              grounded: false,
              rowVersion: 1,
              category: { code: "TRUCK", labelFr: "Camion", labelEn: "Truck" },
              branch: { code: "DLA", name: "Douala" },
            },
          ],
          nextCursor: null,
        },
      ],
    },
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  });
});

afterEach(() => {
  sessionStore.logout(sessionIdentity);
  cleanup();
});

describe("RecordEntryForm with no truck picked", () => {
  const COMPANY = /this cost counts for the company and not for/;

  it("says where an expense without a truck counts, and stays silent for revenue", () => {
    const { unmount } = inPanel(<RecordEntryForm surface="panel" lockDirection onRecorded={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByText(COMPANY)).toBeTruthy();
    unmount();

    inPanel(
      <RecordEntryForm surface="panel" lockDirection initialDirection="REVENUE" onRecorded={vi.fn()} onDismiss={vi.fn()} />,
    );
    expect(screen.queryByText(COMPANY)).toBeNull();
  });
});

describe("RecordEntryForm opened from a vehicle", () => {
  it("shows the vehicle instead of the asset picker and charges the line to it and its work order", async () => {
    const client = recordingClient(posted);
    const onRecorded = vi.fn();
    inPanel(
      <RecordEntryForm
        surface="panel"
        lockDirection
        pinnedAssetId={ASSET_ID}
        link={{ workOrderId: WORK_ORDER_ID }}
        defaultCategoryCode="REPAIRS"
        defaultBranchCode="DLA"
        back={{ label: "WO-00000040 · Brake pads", onBack: vi.fn() }}
        client={client}
        onRecorded={onRecorded}
        onDismiss={vi.fn()}
      />,
    );

    const panel = screen.getByRole("dialog", { name: "Record expense" });
    // Pinned: shown read-only, with no picker to move the cost elsewhere.
    expect(within(panel).getByText("Vehicle")).toBeTruthy();
    await waitFor(() => expect(within(panel).getByText(/^DLA-T-001/)).toBeTruthy());
    expect(within(panel).queryByLabelText("Truck")).toBeNull();
    // Opened as an expense, it offers no revenue tab.
    expect(within(panel).queryByRole("tablist")).toBeNull();
    // The host's category is preselected; the vehicle's home branch is said, not asked.
    expect(within(panel).getByLabelText("What for").textContent).toContain("Repairs");
    expect(within(panel).getByText("Douala if you leave this empty.")).toBeTruthy();

    await userEvent.type(within(panel).getByLabelText("Amount"), "85000");
    const submit = within(panel).getByRole("button", { name: "Record the expense" });
    expect(within(submit.parentElement!).getAllByRole("button").map((button) => button.textContent))
      .toEqual(["Cancel", "Record the expense"]);
    await userEvent.click(submit);

    await waitFor(() => expect(onRecorded).toHaveBeenCalledOnce());
    expect(client.seen[0]!.name).toBe("record-expense");
    const payload = recordExpensePayload.parse(client.seen[0]!.payload);
    expect(payload.categoryCode).toBe("REPAIRS");
    expect(payload.branchCode).toBe("DLA");
    expect(payload.postings).toEqual([
      {
        assetId: ASSET_ID,
        workOrderId: WORK_ORDER_ID,
        amountMinor: 85_000,
        assetAttribution: "DIRECT",
      },
    ]);
    expect(onRecorded).toHaveBeenCalledWith(posted.ok && posted.outcome, "DLA");
    expect(mocks.toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", title: "Expense recorded and counted" }),
    );
  });

  it("puts a trip link on the same single line, never a second entry", async () => {
    const client = recordingClient(posted);
    inPanel(
      <RecordEntryForm
        surface="panel"
        lockDirection
        pinnedAssetId={ASSET_ID}
        pinnedAssetLabel="DLA-T-001"
        link={{ activityId: ACTIVITY_ID }}
        defaultCategoryCode="FUEL"
        defaultBranchCode="DLA"
        client={client}
        onRecorded={vi.fn()}
      />,
    );

    await userEvent.type(screen.getByLabelText("Amount"), "20000");
    await userEvent.click(screen.getByRole("button", { name: "Record the expense" }));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    const payload = recordExpensePayload.parse(client.seen[0]!.payload);
    expect(payload.postings).toHaveLength(1);
    expect(payload.postings[0]).toMatchObject({
      assetId: ASSET_ID,
      activityId: ACTIVITY_ID,
      amountMinor: 20_000,
    });
  });

  it("names a revenue form as revenue when the direction is fixed", () => {
    inPanel(
      <RecordEntryForm
        surface="panel"
        initialDirection="REVENUE"
        lockDirection
        pinnedAssetId={ASSET_ID}
        pinnedAssetLabel="DLA-T-001"
        onRecorded={vi.fn()}
      />,
    );

    expect(screen.getByRole("dialog", { name: "Record revenue" })).toBeTruthy();
  });
});

describe("RecordEntryForm switching between expense and revenue (#449)", () => {
  function openRecord() {
    inPanel(
      <RecordEntryForm
        surface="panel"
        defaultBranchCode="DLA"
        client={recordingClient(posted)}
        onRecorded={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    return screen.getByRole("dialog");
  }

  it("does not flag an untouched category when the direction flips", async () => {
    const panel = openRecord();

    await userEvent.click(within(panel).getByRole("tab", { name: "Revenue" }));

    expect(within(panel).getByRole("tab", { name: "Revenue" }).getAttribute("aria-selected"))
      .toBe("true");
    expect(within(panel).queryByText(/This field is required/)).toBeNull();
  });

  it("clears a picked category on the flip without calling the empty field an error", async () => {
    const panel = openRecord();
    await userEvent.click(within(panel).getByLabelText("What for"));
    await userEvent.click(await screen.findByRole("option", { name: "Fuel" }));
    expect(within(panel).getByLabelText("What for").textContent).toContain("Fuel");

    await userEvent.click(within(panel).getByRole("tab", { name: "Revenue" }));

    expect(within(panel).getByLabelText("What for").textContent).not.toContain("Fuel");
    expect(within(panel).queryByText(/This field is required/)).toBeNull();
    // Sent without one, it says what is missing.
    await userEvent.click(within(panel).getByRole("button", { name: "Record the revenue" }));
    expect((await within(panel).findAllByText("This field is required.")).length).toBeGreaterThan(0);
  });
});

describe("RecordEntryForm asking which trip earned the money", () => {
  const trip = (id: string, startedAt: string, legs = true) => ({
    id,
    startedAt,
    originName: legs ? "Douala" : null,
    destinationName: legs ? "Ngaoundéré" : null,
    activityType: { code: "HAUL", labelFr: "Transport", labelEn: "Haulage" },
    primaryAssetId: ASSET_ID,
    primaryAssetCode: "DLA-T-001",
  });
  const withTrips = (items: unknown[]) =>
    mocks.useActivities.mockReturnValue({ data: { pages: [{ items, nextCursor: null }] } });

  function openRevenue(client: CommandClient, props: Partial<RecordEntryFormProps> = {}) {
    inPanel(
      <MeCtx.Provider
        value={{ principalId: ENTRY_ID, role: "ADMIN", enabledModules: ["FINANCE", "ACTIVITIES"] } as never}
      >
        <RecordEntryForm
          surface="panel"
          initialDirection="REVENUE"
          pinnedAssetId={ASSET_ID}
          pinnedAssetLabel="LT 123 AB"
          defaultCategoryCode="FREIGHT"
          defaultBranchCode="DLA"
          client={client}
          onRecorded={vi.fn()}
          {...props}
        />
      </MeCtx.Provider>,
    );
    return screen.getByRole("dialog");
  }
  const line = (client: { seen: Seen[] }) =>
    (client.seen[0]!.payload as { postings: { assetId?: string; activityId?: string }[] }).postings[0];

  beforeEach(() => withTrips([trip(ACTIVITY_ID, "2026-07-29T12:00:00.000Z")]));

  it("puts the chosen trip on the line", async () => {
    const client = recordingClient(posted);
    const panel = openRevenue(client);
    await userEvent.type(within(panel).getByLabelText("Amount"), "500000");
    await userEvent.click(within(panel).getByRole("radio", { name: "Douala → Ngaoundéré · 29 July 2026" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Record the revenue" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(line(client)).toMatchObject({ assetId: ASSET_ID, activityId: ACTIVITY_ID });
    expect(mocks.useActivities).toHaveBeenCalledWith(expect.objectContaining({ assetId: ASSET_ID }));
  });

  it.each([
    ["answered with none of them", true],
    ["left unanswered", false],
  ])("records the money without a trip when %s", async (_case, answer) => {
    const client = recordingClient(posted);
    const panel = openRevenue(client);
    await userEvent.type(within(panel).getByLabelText("Amount"), "500000");
    if (answer) await userEvent.click(within(panel).getByRole("radio", { name: "Another activity, or none" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Record the revenue" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(line(client)).toMatchObject({ assetId: ASSET_ID });
    expect(line(client)).not.toHaveProperty("activityId");
  });

  it("asks nothing for an expense, or when there is no trip", async () => {
    const question = "Which activity earned it?";
    const panel = openRevenue(recordingClient(posted));
    expect(within(panel).getByText(question)).toBeTruthy();
    await userEvent.click(within(panel).getByRole("tab", { name: "Expense" }));
    expect(within(panel).queryByText(question)).toBeNull();
    cleanup();

    withTrips([]);
    expect(within(openRevenue(recordingClient(posted))).queryByText(question)).toBeNull();
  });

  const anyVehicle = { pinnedAssetId: undefined, pinnedAssetLabel: undefined };

  it("asks for the trip before the vehicle, and the trip fills in its vehicle", async () => {
    const client = recordingClient(posted);
    const panel = openRevenue(client, anyVehicle);
    expect(mocks.useActivities).toHaveBeenLastCalledWith({ sort: "startedAt:desc" });
    const labels = [...panel.querySelectorAll("[data-slot=kit-label]")].map((node) => node.textContent);
    expect(labels.indexOf("Which activity earned it?")).toBe(labels.indexOf("Asset") - 1);
    expect(within(panel).getByText("Photo of the proof of payment")).toBeTruthy();

    await userEvent.type(within(panel).getByLabelText("Amount"), "500000");
    await userEvent.click(
      within(panel).getByRole("radio", { name: "DLA-T-001 · Douala → Ngaoundéré · 29 July 2026" }),
    );
    expect(within(panel).getByRole("combobox", { name: "Asset" }).textContent).toContain("DLA-T-001");
    // The list stays the list of all trips, so a wrong pick can be put right.
    expect(mocks.useActivities).toHaveBeenLastCalledWith({ sort: "startedAt:desc" });
    await userEvent.click(within(panel).getByRole("button", { name: "Record the revenue" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(line(client)).toMatchObject({ assetId: ASSET_ID, activityId: ACTIVITY_ID });
  });

  it("takes the vehicle back out when the person answers none", async () => {
    const client = recordingClient(posted);
    const panel = openRevenue(client, anyVehicle);
    await userEvent.type(within(panel).getByLabelText("Amount"), "500000");
    await userEvent.click(within(panel).getByRole("radio", { name: /Ngaoundéré/ }));
    await userEvent.click(within(panel).getByRole("radio", { name: "Another activity, or none" }));
    expect(within(panel).getByRole("combobox", { name: "Asset" }).textContent).not.toContain("DLA-T-001");
    await userEvent.click(within(panel).getByRole("button", { name: "Record the revenue" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(line(client)).toMatchObject({ amountMinor: 500_000 });
    expect(line(client)?.assetId).toBeUndefined();
    expect(line(client)?.activityId).toBeUndefined();
  });

  it("offers a search with none first once there are many trips", async () => {
    withTrips(
      Array.from({ length: 12 }, (_, index) =>
        trip(`00000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`, "2026-07-29T12:00:00.000Z"),
      ),
    );
    const panel = openRevenue(recordingClient(posted), anyVehicle);
    await userEvent.click(within(panel).getByRole("combobox", { name: "Which activity earned it?" }));
    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(13);
    expect(options[0]?.textContent).toBe("Another activity, or none");
  });

  it("forgets the trip when another vehicle is chosen", async () => {
    const client = recordingClient(posted);
    const panel = openRevenue(client, { pinnedAssetId: undefined, pinnedAssetLabel: undefined });
    const [truck] = mocks.useAssets().data.pages[0].items;
    const OTHER_ID = "00000000-0000-4000-8000-000000000031";
    mocks.useAssets.mockReturnValue({
      ...mocks.useAssets(),
      data: { pages: [{ items: [truck, { ...truck, id: OTHER_ID, assetCode: "DLA-T-002", registrationNumber: "LT 456 CD" }], nextCursor: null }] },
    });
    const pick = async (name: RegExp) => {
      await userEvent.click(within(panel).getByRole("combobox", { name: "Asset" }));
      await userEvent.click(await screen.findByRole("option", { name }));
    };
    await userEvent.type(within(panel).getByLabelText("Amount"), "500000");
    await pick(/LT 123 AB/);
    await userEvent.click(within(panel).getByRole("radio", { name: /Ngaoundéré/ }));
    await pick(/LT 456 CD/);
    expect(within(panel).getByRole<HTMLInputElement>("radio", { name: /Ngaoundéré/ }).checked).toBe(false);
    await userEvent.click(within(panel).getByRole("button", { name: "Record the revenue" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(line(client)).toMatchObject({ assetId: OTHER_ID });
    expect(line(client)).not.toHaveProperty("activityId");
  });
});

describe("RecordEntryForm with one thing the money can be for", () => {
  const FREIGHT = { code: "FREIGHT", labelFr: "Fret", labelEn: "Freight revenue" };

  it("has it picked already, so the person only types the amount", async () => {
    mocks.useCategories.mockReturnValue({ data: [FREIGHT], isPending: false, isError: false });
    const client = recordingClient(posted);
    inPanel(
      <RecordEntryForm
        surface="panel"
        initialDirection="REVENUE"
        lockDirection
        defaultBranchCode="DLA"
        client={client}
        onRecorded={vi.fn()}
      />,
    );
    const panel = screen.getByRole("dialog", { name: "Record revenue" });
    // One answer, already given, is text and not a button to press.
    expect(within(panel).getByRole("group", { name: "What for" }).textContent).toContain("Freight revenue");
    expect(within(panel).queryByRole("radio")).toBeNull();
    await userEvent.type(within(panel).getByLabelText("Amount"), "500000");
    await userEvent.click(within(panel).getByRole("button", { name: "Record the revenue" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.payload).toMatchObject({ categoryCode: "FREIGHT", amountMinor: 500_000 });
  });

  it("picks it when the person turns to revenue, and drops it on the way back", async () => {
    const expenses = mocks.useCategories();
    mocks.useCategories.mockImplementation((kind: string) =>
      kind === "REVENUE_CATEGORY" ? { data: [FREIGHT], isPending: false, isError: false } : expenses,
    );
    inPanel(<RecordEntryForm surface="panel" defaultBranchCode="DLA" client={recordingClient(posted)} onRecorded={vi.fn()} />);
    const panel = screen.getByRole("dialog");
    await userEvent.click(within(panel).getByRole("tab", { name: "Revenue" }));
    expect(within(panel).getByRole("group", { name: "What for" }).textContent).toContain("Freight revenue");
    await userEvent.click(within(panel).getByRole("tab", { name: "Expense" }));
    expect(within(panel).getByLabelText("What for").textContent).not.toContain("Freight");
  });
});

describe("RecordEntryForm asks in the order a person tells it", () => {
  const openForm = (props: Partial<RecordEntryFormProps> = {}, client = recordingClient(posted)) => {
    inPanel(<RecordEntryForm surface="panel" lockDirection client={client} onRecorded={vi.fn()} {...props} />);
    return { panel: screen.getByRole("dialog", { name: "Record expense" }), client };
  };

  it("shows what for, amount, truck and receipt, and folds the rest", () => {
    const { panel } = openForm({ defaultBranchCode: "DLA" });
    const labels = (root: Element) =>
      [...root.querySelectorAll("[data-slot=kit-label]")].map((node) => node.textContent);
    const fold = panel.querySelector("[data-slot=form-optional]")!;
    const inFold = labels(fold);
    expect(labels(panel).filter((label) => !inFold.includes(label))).toEqual([
      "What for",
      "Amount",
      "Description",
      "Asset",
      "Photo of the receipt",
    ]);
    expect(inFold).toEqual(["Supplier", "Date", "Payment method", "Receipt or transfer number", "Branch"]);
    expect(within(panel).getByRole("button", { name: /More details/ }).getAttribute("aria-expanded")).toBe("false");
  });

  it("records today, in cash, when the folded fields stay empty", async () => {
    const { panel, client } = openForm({ defaultBranchCode: "DLA", defaultCategoryCode: "TOLLS" });
    await userEvent.type(within(panel).getByLabelText("Amount"), "3000");
    await userEvent.click(within(panel).getByRole("button", { name: "Record the expense" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(recordExpensePayload.parse(client.seen[0]!.payload)).toMatchObject({
      economicDate: todayLocal(),
      paymentMethod: "CASH",
      branchCode: "DLA",
    });
  });

  it("asks the branch only when nothing says it, and takes the picked truck's", async () => {
    const { panel, client } = openForm({ defaultCategoryCode: "TOLLS" });
    const branch = within(panel).getByRole("group", { name: "Branch" });
    expect(branch.closest("[data-slot=form-optional]")).toBeNull();
    await userEvent.type(within(panel).getByLabelText("Amount"), "3000");
    await userEvent.click(within(panel).getByRole("combobox", { name: "Asset" }));
    await userEvent.click(await screen.findByRole("option", { name: /DLA-T-001/ }));
    await waitFor(() =>
      expect((within(branch).getByRole("radio", { name: "Douala" }) as HTMLInputElement).checked).toBe(true),
    );
    await userEvent.click(within(panel).getByRole("button", { name: "Record the expense" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.payload).toMatchObject({ branchCode: "DLA", postings: [{ assetId: ASSET_ID }] });
  });
});

describe("RecordEntryForm says who acts next", () => {
  const asked: URLSearchParams[] = [];
  const nadege: NextStepResponse = {
    steps: [{ kind: "DECIDE_ENTRY", people: [{ name: "Nadège E.", role: "FINANCE", isYou: false }], others: 0 }],
  };
  const waiting: SubmitResult = posted.ok
    ? { ok: true, outcome: { ...posted.outcome, recordStatus: "SUBMITTED" } }
    : posted;

  beforeEach(() => {
    asked.length = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (!url.startsWith("/v1/next-step?")) return new Response("{}", { status: 404 });
      asked.push(new URLSearchParams(url.split("?")[1]));
      return Response.json(nadege);
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("names them before sending, and keeps the confirmation until the person closes it", async () => {
    const onRecorded = vi.fn();
    inPanel(
      <RecordEntryForm
        surface="panel"
        lockDirection
        pinnedAssetId={ASSET_ID}
        defaultCategoryCode="REPAIRS"
        defaultBranchCode="DLA"
        client={recordingClient(waiting)}
        onRecorded={onRecorded}
      />,
    );
    const panel = screen.getByRole("dialog", { name: "Record expense" });
    await userEvent.type(within(panel).getByLabelText("Amount"), "250000");
    expect(await within(panel).findByText(/Nadège E\. \(Finance\)/)).toBeTruthy();
    await waitFor(() =>
      expect(Object.fromEntries(asked.at(-1)!)).toEqual({
        after: "record-expense",
        amountMinor: "250000",
        branchCode: "DLA",
        categoryCode: "REPAIRS",
      }),
    );

    await userEvent.click(within(panel).getByRole("button", { name: "Record the expense" }));
    expect(await within(panel).findByText("What happens next")).toBeTruthy();
    expect(within(panel).getByText(/Nadège E\. \(Finance\)/)).toBeTruthy();
    // The host closes the form in onRecorded, so it hears of it only now.
    expect(onRecorded).not.toHaveBeenCalled();
    await userEvent.click(within(panel).getAllByRole("button", { name: "Close" })[0]!);
    await waitFor(() => expect(onRecorded).toHaveBeenCalledWith(waiting.ok && waiting.outcome, "DLA"));
  });

  it.each([
    ["fails", () => Promise.resolve(new Response("{}", { status: 500 }))],
    ["never comes", () => new Promise<Response>(() => undefined)],
  ])("sends the entry and says so in the toast when the answer %s, and guesses nobody", async (_case, answer) => {
    vi.stubGlobal("fetch", answer);
    const onRecorded = vi.fn();
    const client = recordingClient(waiting);
    inPanel(
      <RecordEntryForm
        surface="panel"
        lockDirection
        defaultCategoryCode="REPAIRS"
        defaultBranchCode="DLA"
        client={client}
        onRecorded={onRecorded}
      />,
    );
    const panel = screen.getByRole("dialog", { name: "Record expense" });
    await userEvent.type(within(panel).getByLabelText("Amount"), "250000");
    const send = within(panel).getByRole<HTMLButtonElement>("button", { name: "Record the expense" });
    expect(send.disabled).toBe(false);
    await userEvent.click(send);
    await waitFor(() => expect(onRecorded).toHaveBeenCalledOnce(), { timeout: 3_000 });
    expect(client.seen).toHaveLength(1);
    expect(mocks.toastAdd).toHaveBeenCalledOnce();
    expect(within(panel).queryByText("What happens next")).toBeNull();
    expect(panel.querySelector("[data-slot=next-step]")).toBeNull();
  });

  it("tells a cashier the receipt is still missing, and where the Dashboard keeps the entry", async () => {
    const withoutReceipt: SubmitResult = waiting.ok
      ? { ok: true, outcome: { ...waiting.outcome, warnings: ["EVIDENCE_MISSING"] } }
      : waiting;
    inPanel(
      <MeCtx.Provider value={{ principalId: ENTRY_ID, role: "CASHIER", enabledModules: ["FINANCE"] } as never}>
        <RecordEntryForm
          surface="panel"
          lockDirection
          defaultCategoryCode="REPAIRS"
          defaultBranchCode="DLA"
          client={recordingClient(withoutReceipt)}
          onRecorded={vi.fn()}
        />
      </MeCtx.Provider>,
    );
    const panel = screen.getByRole("dialog", { name: "Record expense" });
    await userEvent.type(within(panel).getByLabelText("Amount"), "250000");
    await within(panel).findByText(/Nadège E\. \(Finance\)/);
    await userEvent.click(within(panel).getByRole("button", { name: "Record the expense" }));
    expect(
      await within(panel).findByText(
        "The receipt is still missing. You can add it from the Dashboard, under “My missing receipts”.",
      ),
    ).toBeTruthy();
    // Said once: the general warning would repeat it.
    expect(within(panel).getAllByText(/receipt/i, { selector: "p" })).toHaveLength(1);
  });

  it("asks who decides a late invoice, which waits whatever its amount", async () => {
    inPanel(
      <MeCtx.Provider value={{ principalId: ENTRY_ID, role: "ADMIN", enabledModules: ["FINANCE"] } as never}>
        <RecordEntryForm
          surface="panel"
          lockDirection
          lateCost
          pinnedAssetId={ASSET_ID}
          defaultCategoryCode="REPAIRS"
          defaultBranchCode="DLA"
          onRecorded={vi.fn()}
        />
      </MeCtx.Provider>,
    );
    await userEvent.type(screen.getByLabelText("Amount"), "500");
    await waitFor(() => expect(Object.fromEntries(asked.at(-1)!)).toMatchObject({ waiting: "true", makerId: ENTRY_ID }));
  });
});

describe("RecordEntryForm warns before sending into a locked month (#737)", () => {
  const month = todayLocal().slice(0, 7);
  const periods = (locked: string[]) => ({
    currentPeriodCode: month,
    periods: locked.map((periodCode) => ({ periodCode, status: "LOCKED", lockedAt: null, entryCount: 1, rowVersion: 1 })),
  });
  const open = () => {
    inPanel(<RecordEntryForm surface="panel" lockDirection defaultBranchCode="DLA" onRecorded={vi.fn()} />);
    return screen.getByRole("dialog", { name: "Record expense" });
  };

  it("says the entry waits, and where the month is reopened, with the date left on today", () => {
    mocks.usePeriods.mockReturnValue({ data: periods([month]) });
    const note = within(open()).getByText(/ is closed\. The entry/);
    expect(note.textContent).toContain("Accounting months");
    // Never hidden in the fold.
    expect(note.closest("[data-slot=form-optional]")).toBeNull();
  });

  it("says which month a late entry counts in, and how to count it in its own", async () => {
    mocks.usePeriods.mockReturnValue({ data: periods(["2026-01"]) });
    const panel = open();
    expect(within(panel).queryByText(/ is closed\. The entry/)).toBeNull();
    await userEvent.click(within(panel).getByRole("button", { name: /More details/ }));
    await userEvent.type(within(panel).getByLabelText("Date"), "12/01/2026{Tab}");
    const note = await within(panel).findByText(/^January 2026 is closed\./);
    expect(note.textContent).toMatch(/will count in .+ must first open that month again in Accounting months\.$/);
  });
});

describe("entry decisions on a record panel", () => {
  const entry = {
    id: ENTRY_ID,
    rowVersion: 3,
    economicDate: "2026-07-29",
    entryNumber: "DLA-2026-00014",
    description: "Brake pads",
    category: { code: "MAINTENANCE", labelFr: "Entretien", labelEn: "Maintenance", layer: null },
    amountMinor: 180_000,
    currency: "XAF",
    recordedBy: { principalId: "00000000-0000-4000-8000-000000000070", displayName: "Hervé", scope: "WORKSPACE" as const },
  };

  it("names the entry it rejects and says what happens next (#515)", () => {
    const description = () => {
      const id = screen.getByRole("dialog").getAttribute("aria-describedby") ?? "";
      const node = document.getElementById(id);
      return {
        // Money keeps its no-break space; compare words, not space characters.
        text: node?.textContent?.replace(/\s/g, " "),
        unbroken: node?.querySelector("[data-record-number]")?.textContent,
      };
    };
    inPanel(<RejectEntryForm surface="panel" entry={entry} client={recordingClient(posted)} onDismiss={vi.fn()} />);
    expect(description()).toEqual({
      text: "DLA-2026-00014 · Brake pads · 180 000 FCFA. Your reason is shown to Hervé, who can record it again. It is not counted.",
      unbroken: "DLA-2026-00014",
    });
    cleanup();

    // Without a description it names the category, and nobody it cannot name.
    const bare = { ...entry, description: null, recordedBy: { ...entry.recordedBy, displayName: null } };
    inPanel(<RejectEntryForm surface="panel" entry={bare} client={recordingClient(posted)} onDismiss={vi.fn()} />);
    expect(description().text).toBe(
      "DLA-2026-00014 · Maintenance · 180 000 FCFA. Your reason is shown to whoever recorded it, and they can record it again. It is not counted.",
    );
  });

  it("approves at the version the approver was shown", async () => {
    const client = recordingClient(posted);
    const onDismiss = vi.fn();
    inPanel(
      <ApproveEntryForm surface="panel" entry={entry} client={client} onDismiss={onDismiss} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Approve entry" }));

    await waitFor(() => expect(onDismiss).toHaveBeenCalledOnce());
    expect(client.seen[0]!.name).toBe("approve-entry");
    expect(client.seen[0]!.payload).toEqual({ entryId: ENTRY_ID });
    expect(client.seen[0]!.envelope.expectedVersion).toBe(3);
  });

  it("will not reject without a reason", async () => {
    const client = recordingClient(posted);
    inPanel(
      <RejectEntryForm surface="panel" entry={entry} client={client} onDismiss={vi.fn()} />,
    );

    const submit = screen.getByRole("button", { name: "Reject entry" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(within(submit.parentElement!).getAllByRole("button").map((button) => button.textContent))
      .toEqual(["Cancel", "Reject entry"]);
    const reason = screen.getByRole("textbox", { name: "Rejection reason" });
    expect(reason.hasAttribute("required")).toBe(true);
    expect(reason.getAttribute("aria-required")).toBe("true");
    await userEvent.type(reason, "Duplicate");
    expect(submit.disabled).toBe(false);
  });

  function openCancel(client: CommandClient, extra: { onReversed?: (id: string, code: string) => void; onRecordAgain?: () => void; onOpenWorkOrder?: () => void } = {}) {
    inPanel(<ReverseEntryForm surface="panel" entry={entry} client={client} onDismiss={vi.fn()} {...extra} />);
    return screen.getByRole("dialog", { name: "Cancel entry" });
  }

  it.each([
    ["another month is open", ["2026-07"], "July 2026 is closed. The cancellation will count in December 2026."],
    ["no month is open", ["2026-07", "2026-12"], "July 2026 is closed. The Director must open it again in Accounting months before this entry can be cancelled."],
  ])("says what a closed month does to the cancellation when %s", (_case, locked, words) => {
    mocks.usePeriods.mockReturnValue({
      data: { currentPeriodCode: "2026-12", periods: locked.map((periodCode) => ({ periodCode, status: "LOCKED" })) },
    });
    expect(within(openCancel(recordingClient(posted))).getByText(words)).toBeTruthy();
  });

  it("says nothing about months when the entry's own month is open", () => {
    mocks.usePeriods.mockReturnValue({ data: { currentPeriodCode: "2026-12", periods: [] } });
    expect(within(openCancel(recordingClient(posted))).queryByText(/is closed/)).toBeNull();
  });

  it("asks for a reason from the short list, with Cancel entry last and destructive (#426)", async () => {
    const panel = openCancel(recordingClient(posted));
    const reasons = within(panel).getByRole("radiogroup", { name: "Why cancel this entry?" });
    expect(within(reasons).getAllByRole("radio").map((radio) => radio.getAttribute("aria-label") ?? radio.closest("label")?.textContent)).toEqual([
      "Entered twice",
      "Didn't happen",
      "Wrong details, to record again",
      "Other",
    ]);
    const submit = within(panel).getByRole("button", { name: "Cancel entry" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(submit.getAttribute("data-variant") ?? submit.className).toMatch(/destructive/);
    expect(within(submit.parentElement!).getAllByRole("button").map((button) => button.textContent))
      .toEqual(["Keep entry", "Cancel entry"]);
    // The text field is for Other only.
    expect(within(panel).queryByRole("textbox")).toBeNull();
  });

  it("sends the exact v2 payload for a listed reason, one cancellation id per opening", async () => {
    const client = recordingClient(posted);
    const onReversed = vi.fn();
    const panel = openCancel(client, { onReversed });

    await userEvent.click(within(panel).getByRole("radio", { name: "Entered twice" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Cancel entry" }));

    await waitFor(() => expect(onReversed).toHaveBeenCalledOnce());
    const sent = client.seen[0] as Seen & { version: number };
    expect(sent.name).toBe("reverse-entry");
    expect(sent.version).toBe(2);
    const payload = sent.payload as { reversalEntryId: string };
    expect(sent.payload).toEqual({
      reversalEntryId: payload.reversalEntryId,
      originalEntryId: ENTRY_ID,
      reasonCode: "ENTERED_TWICE",
    });
    expect(reverseEntryPayload.safeParse(sent.payload).success).toBe(true);
    expect(onReversed).toHaveBeenCalledWith(payload.reversalEntryId, "ENTERED_TWICE");
    expect(sent.envelope.expectedVersion).toBe(3);
  });

  it("requires words for Other and sends them trimmed", async () => {
    const client = recordingClient(posted);
    const panel = openCancel(client, { onReversed: vi.fn() });
    const submit = within(panel).getByRole("button", { name: "Cancel entry" }) as HTMLButtonElement;

    await userEvent.click(within(panel).getByRole("radio", { name: "Other" }));
    const text = within(panel).getByRole("textbox", { name: "Say why" });
    expect(text.getAttribute("aria-required")).toBe("true");
    expect(submit.disabled).toBe(true);
    await userEvent.type(text, "  Card refunded  ");
    expect(submit.disabled).toBe(false);
    await userEvent.click(submit);

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.payload).toMatchObject({ reasonCode: "OTHER", reasonText: "Card refunded" });
  });

  it("offers Record again after a cancellation for wrong details", async () => {
    const onRecordAgain = vi.fn();
    const panel = openCancel(recordingClient(posted), { onRecordAgain });

    await userEvent.click(within(panel).getByRole("radio", { name: "Wrong details, to record again" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Cancel entry" }));

    await userEvent.click(await screen.findByRole("button", { name: "Record again" }));
    expect(onRecordAgain).toHaveBeenCalledOnce();
  });

  it("hands a work-order cost to the work order instead of Record again (#559)", async () => {
    const onOpenWorkOrder = vi.fn();
    const client = recordingClient(posted);
    const panel = openCancel(client, { onOpenWorkOrder });

    expect(within(panel).queryByText(/books work-order costs/)).toBeNull();
    await userEvent.click(within(panel).getByRole("radio", { name: "Wrong details, to record again" }));
    expect(within(panel).getByText(/Only the Director, the Administrator or a technician books work-order costs/)).toBeTruthy();
    await userEvent.click(within(panel).getByRole("button", { name: "Cancel entry" }));

    expect(await screen.findByText(/Ask the Director, the Administrator or the work order's technician/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Record again" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Open the work order" }));
    expect(onOpenWorkOrder).toHaveBeenCalledOnce();
    expect(client.seen.map((sent) => sent.name)).toEqual(["reverse-entry"]);
  });

  it("closes straight away for the other reasons", async () => {
    const onRecordAgain = vi.fn();
    const onDismiss = vi.fn();
    inPanel(
      <ReverseEntryForm surface="panel" entry={entry} client={recordingClient(posted)} onDismiss={onDismiss} onRecordAgain={onRecordAgain} />,
    );
    await userEvent.click(screen.getByRole("radio", { name: "Didn't happen" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel entry" }));
    await waitFor(() => expect(onDismiss).toHaveBeenCalledOnce());
    expect(screen.queryByRole("button", { name: "Record again" })).toBeNull();
  });
});

describe("RecordEntryForm editing the author's pending entry", () => {
  const BRANCH_ID = "00000000-0000-4000-8000-000000000070";
  const AUTHOR_ID = "00000000-0000-4000-8000-000000000080";

  const pending: FinancialEntryDetail = {
    id: ENTRY_ID,
    entryNumber: "DLA-2026-00012",
    direction: "EXPENSE",
    status: "SUBMITTED",
    category: { code: "REPAIRS", labelFr: "Réparations", labelEn: "Repairs", layer: "DIRECT" },
    amountMinor: 45_000,
    currency: "XAF",
    economicDate: "2026-09-12",
    postingPeriodCode: null,
    isLatePosting: false,
    branchId: BRANCH_ID,
    counterpartyName: "Garage Tchinda",
    assetCodes: [],
    vehicles: [],
    supplierId: null,
    paymentMethod: "MOMO",
    estimateStatus: "ACTUAL",
    postedAt: null,
    rowVersion: 4,
    reversesEntryId: null,
    recordedBy: { principalId: AUTHOR_ID, displayName: "Amina", scope: "WORKSPACE" },
    approval: null,
    evidence: { state: "PAYMENT_REFERENCE", artifactCount: 0 },
    litres: null,
    litresAboveTank: null,
    assetShareMinor: null,
    assetLinks: null,
    links: {
      activityId: null,
      activityNumber: null,
      workOrderId: null,
      workOrderAssetId: null,
      workOrderNumber: null,
      workOrderDescription: null,
    },
    description: "Plaquettes de frein",
    paymentReference: "MP-778",
    sourceReference: null,
    rejectedReason: null,
    rejection: null,
    reversedByEntryId: null,
    cancellation: null,
    postings: [
      {
        lineNo: 1,
        amountMinor: 45_000,
        assetId: ASSET_ID,
        assetCode: "DLA-T-001",
        assetAttribution: "DIRECT",
        activityId: null,
        workOrderId: WORK_ORDER_ID,
        category: { code: "REPAIRS", labelFr: "Réparations", labelEn: "Repairs" },
      },
    ],
    evidenceFiles: [],
    directionDecides: false,
    approver: null,
  };

  const submitted: SubmitResult = {
    ok: true,
    outcome: {
      commandId: "c2",
      recordId: ENTRY_ID,
      rowVersion: 5,
      recordStatus: "SUBMITTED",
      warnings: [],
      idempotentReplay: false,
    },
  };

  beforeEach(() => {
    mocks.useAssetRegistrationReference.mockReturnValue({
      data: {
        assetClasses: [],
        branches: [
          { id: BRANCH_ID, code: "DLA", name: "Douala" },
          { id: "00000000-0000-4000-8000-000000000071", code: "YDE", name: "Yaoundé" },
        ],
      },
      isPending: false,
      isError: false,
    });
  });

  function openEdit(client: CommandClient, onRecorded = vi.fn()) {
    inPanel(
      <RecordEntryForm
        surface="panel"
        editing={pending}
        pinnedAssetId={ASSET_ID}
        pinnedAssetLabel="DLA-T-001"
        client={client}
        onRecorded={onRecorded}
        onDismiss={vi.fn()}
      />,
    );
    return screen.getByRole("dialog", { name: "Edit entry DLA-2026-00012" });
  }

  it("records again from a cancelled entry: pre-filled, a new entry through the normal record command (#426)", async () => {
    const client = recordingClient(posted);
    const onRecorded = vi.fn();
    const cancelled: FinancialEntryDetail = { ...pending, status: "REVERSED", postedAt: "2026-09-12T08:00:00.000Z" };
    inPanel(
      <RecordEntryForm surface="panel" recordAgainFrom={cancelled} client={client} onRecorded={onRecorded} onDismiss={vi.fn()} />,
    );
    const panel = screen.getByRole("dialog", { name: "Record expense" });

    const amount = within(panel).getByLabelText("Amount") as HTMLInputElement;
    expect(amount.value).toMatch(/^45\s?000$/);
    expect(within(panel).getByLabelText("What for").textContent).toContain("Repairs");
    expect(within(panel).getByLabelText("Payment method").textContent).toContain("Mobile Money");
    expect((within(panel).getByLabelText("Date") as HTMLInputElement).value).toBe("12/09/2026");
    expect((within(panel).getByLabelText("Description") as HTMLTextAreaElement).value).toBe(
      "Plaquettes de frein",
    );
    expect(within(panel).getByText("Douala if you leave this empty.")).toBeTruthy();

    await userEvent.clear(amount);
    await userEvent.type(amount, "40000");
    await userEvent.click(within(panel).getByRole("button", { name: "Record the expense" }));

    await waitFor(() => expect(onRecorded).toHaveBeenCalledOnce());
    const sent = client.seen[0] as Seen & { version: number };
    expect(sent.name).toBe("record-expense");
    const payload = recordExpensePayload.parse(sent.payload);
    expect(payload.entryId).not.toBe(ENTRY_ID);
    expect(payload).toMatchObject({
      branchCode: "DLA",
      categoryCode: "REPAIRS",
      economicDate: "2026-09-12",
      amountMinor: 40_000,
      paymentMethod: "MOMO",
      counterpartyName: "Garage Tchinda",
      description: "Plaquettes de frein",
      paymentReference: "MP-778",
    });
    // Nothing is matched by name (ADR-0016), so the typed payee rides as typed.
    expect(sent.version).toBe(4);
    expect("supplierId" in payload).toBe(false);
    expect(payload.postings).toEqual([
      expect.objectContaining({ assetId: ASSET_ID, workOrderId: WORK_ORDER_ID, amountMinor: 40_000 }),
    ]);
  });

  it("carries the cancelled entry's receipts, except one taken off (#728)", async () => {
    const client = recordingClient(posted);
    const file = (artifactId: string, originalFileName: string) => ({
      artifactId,
      originalFileName,
      mimeType: "image/jpeg",
      sizeBytes: 240_000,
      sha256: "0".repeat(64),
      attachedAt: "2026-09-12T08:00:00.000Z",
      attachedBy: { principalId: null, displayName: null, scope: "WORKSPACE" as const },
      via: "RECORDED" as const,
    });
    const [kept, dropped] = [crypto.randomUUID(), crypto.randomUUID()];
    const cancelled: FinancialEntryDetail = {
      ...pending,
      status: "REVERSED",
      postedAt: "2026-09-12T08:00:00.000Z",
      evidenceFiles: [file(kept, "facture.jpg"), file(dropped, "floue.jpg")],
    };
    inPanel(
      <RecordEntryForm surface="panel" recordAgainFrom={cancelled} client={client} onRecorded={vi.fn()} onDismiss={vi.fn()} />,
    );
    const panel = screen.getByRole("dialog", { name: "Record expense" });

    expect(within(panel).getByText("facture.jpg")).toBeTruthy();
    await userEvent.click(within(panel).getByRole("button", { name: /floue\.jpg/ }));
    await userEvent.click(within(panel).getByRole("button", { name: "Record the expense" }));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.envelope.sourceArtifactIds).toEqual([kept]);
  });

  it("records again a cost on a completed work order as a late invoice: approval hint, reason required (#613)", async () => {
    const client = recordingClient(submitted);
    const cancelled: FinancialEntryDetail = {
      ...pending,
      status: "REVERSED",
      postedAt: "2026-09-12T08:00:00.000Z",
      description: null,
      lateWorkOrderCost: true,
    };
    inPanel(
      <RecordEntryForm surface="panel" recordAgainFrom={cancelled} client={client} onRecorded={vi.fn()} onDismiss={vi.fn()} />,
    );
    const panel = screen.getByRole("dialog", { name: "Record expense" });

    expect(
      within(panel).getByText("This work is completed: the invoice goes to approval, whatever its amount."),
    ).toBeTruthy();
    expect(within(panel).queryByLabelText("Description")).toBeNull();
    const submit = within(panel).getByRole("button", { name: "Record the expense" });
    expect(within(panel).getByText("Douala if you leave this empty.")).toBeTruthy();
    // Who paid replaces the payment method, and nothing leaves without an answer (#891).
    expect(within(panel).queryByLabelText("Payment method")).toBeNull();
    expect(submit.hasAttribute("disabled")).toBe(true);
    await userEvent.click(within(panel).getByRole("radio", { name: /^Not paid yet/ }));
    // No reason, no invoice: the server would refuse it (LATE_COST_REASON_REQUIRED).
    await userEvent.click(submit);
    expect((await within(panel).findAllByText("This field is required.")).length).toBeGreaterThan(0);
    expect(client.seen).toHaveLength(0);
    await userEvent.type(within(panel).getByLabelText("Reason"), "Invoice re-entered with the right amount");
    await userEvent.click(submit);
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({ name: "record-expense", version: 4 });
    expect(recordExpensePayload.parse(client.seen[0]!.payload).settlement).toEqual({ paidBy: "NOT_PAID" });
  });

  it("shows the supplier an entry names read-only, and the edit keeps update-pending-entry (ADR-0016)", async () => {
    const client = recordingClient(posted);
    inPanel(
      <RecordEntryForm
        surface="panel"
        editing={{ ...pending, supplierId: "00000000-0000-4000-8000-000000000070" }}
        pinnedAssetId={ASSET_ID}
        client={client}
        onRecorded={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    const panel = screen.getByRole("dialog", { name: "Edit entry DLA-2026-00012" });
    const supplier = panel.querySelector("[data-slot='entry-supplier']")!;
    expect(supplier.textContent).toContain("Supplier");
    expect(supplier.textContent).toContain("Garage Tchinda");
    expect(within(panel).queryByLabelText("Paid to")).toBeNull();
    expect(within(panel).queryByRole("combobox", { name: /supplier/i })).toBeNull();

    await userEvent.click(within(panel).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.name).toBe("update-pending-entry");
  });

  it("keeps the entry number in the title on one line (#442)", () => {
    const panel = openEdit(recordingClient(submitted));
    const numbers = [...panel.querySelectorAll("[data-slot='sheet-title'] [data-record-number]")];
    expect(numbers.map((node) => node.textContent)).toEqual(["DLA-2026-00012"]);
  });

  it("opens pre-filled with what the author recorded", () => {
    const panel = openEdit(recordingClient(submitted));

    expect((within(panel).getByLabelText("Amount") as HTMLInputElement).value).toMatch(/^45\s?000$/);
    expect(within(panel).getByLabelText("What for").textContent).toContain("Repairs");
    expect(within(panel).getByLabelText("Payment method").textContent).toContain("Mobile Money");
    expect((within(panel).getByLabelText("Date") as HTMLInputElement).value).toBe("12/09/2026");
    expect((within(panel).getByLabelText("Paid to") as HTMLInputElement).value).toBe(
      "Garage Tchinda",
    );
    expect((within(panel).getByLabelText("Description") as HTMLTextAreaElement).value).toBe(
      "Plaquettes de frein",
    );
    expect((within(panel).getByLabelText("Receipt or transfer number") as HTMLInputElement).value).toBe(
      "MP-778",
    );
    // Direction and branch stay as recorded; files go through "attach a receipt".
    expect(within(panel).queryByRole("tablist")).toBeNull();
    expect(within(panel).queryByRole("combobox", { name: "Branch" })).toBeNull();
    expect(within(panel).getByText("Douala (DLA)")).toBeTruthy();
    expect(within(panel).queryByText("Photo of the receipt")).toBeNull();
  });

  it("saves the new amount with update-pending-entry at the version shown, keeping the line's links", async () => {
    const client = recordingClient(submitted);
    const onRecorded = vi.fn();
    const panel = openEdit(client, onRecorded);

    const amount = within(panel).getByLabelText("Amount");
    await userEvent.clear(amount);
    await userEvent.type(amount, "54000");
    await userEvent.click(within(panel).getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(onRecorded).toHaveBeenCalledOnce());
    expect(client.seen[0]!.name).toBe("update-pending-entry");
    expect(client.seen[0]!.envelope.expectedVersion).toBe(4);
    const payload = updatePendingEntryPayload.parse(client.seen[0]!.payload);
    expect(payload).toMatchObject({
      entryId: ENTRY_ID,
      categoryCode: "REPAIRS",
      amountMinor: 54_000,
      paymentMethod: "MOMO",
      paymentReference: "MP-778",
      economicDate: "2026-09-12",
    });
    expect(payload.postings).toEqual([
      { assetId: ASSET_ID, workOrderId: WORK_ORDER_ID, amountMinor: 54_000, assetAttribution: "DIRECT" },
    ]);
    expect(mocks.toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", title: "Entry updated, still to approve" }),
    );
  });

  it("opens on the litres recorded, and saves the corrected ones (#766)", async () => {
    const client = recordingClient(submitted);
    const fuel = { ...pending.category, code: "FUEL", labelFr: "Carburant", labelEn: "Fuel" };
    inPanel(
      <RecordEntryForm
        surface="panel"
        editing={{ ...pending, category: fuel, litres: 350.5 }}
        pinnedAssetId={ASSET_ID}
        client={client}
        onRecorded={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    const litres = screen.getByLabelText("Litres") as HTMLInputElement;
    expect(litres.value).toBe("350.5");
    await userEvent.clear(litres);
    await userEvent.type(litres, "340");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({ name: "update-pending-entry", version: 2, payload: { litres: 340 } });
  });

  it("says the entry was decided meanwhile when an approver acted first", async () => {
    const client = recordingClient({ ok: false, code: "VERSION_CONFLICT" });
    const onRecorded = vi.fn();
    const panel = openEdit(client, onRecorded);

    await userEvent.click(within(panel).getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(within(panel).getByText("This entry has already been decided")).toBeTruthy());
    expect(onRecorded).not.toHaveBeenCalled();
    expect(within(panel).queryByRole("button", { name: "Save changes" })).toBeNull();
  });

  it("reads a refusal for status the same way", async () => {
    const panel = openEdit(recordingClient({ ok: false, code: "INVALID_STATE_TRANSITION" }));

    await userEvent.click(within(panel).getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(within(panel).getByText("This entry has already been decided")).toBeTruthy());
  });
});

describe("RecordEntryForm: the litres of a fuel expense (#766)", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) =>
      url === `/v1/assets/${ASSET_ID}` ? Response.json(asset({ id: ASSET_ID, tankLitres: 400 })) : new Response("{}", { status: 404 }),
    ));
  });

  afterEach(() => vi.unstubAllGlobals());

  function openExpense(client: CommandClient, props: Partial<RecordEntryFormProps> = {}) {
    const onRecorded = vi.fn();
    inPanel(
      <RecordEntryForm
        surface="panel"
        lockDirection
        pinnedAssetId={ASSET_ID}
        defaultCategoryCode="FUEL"
        defaultBranchCode="DLA"
        client={client}
        onRecorded={onRecorded}
        onDismiss={vi.fn()}
        {...props}
      />,
    );
    return { panel: screen.getByRole("dialog"), onRecorded };
  }

  async function pickCategory(panel: HTMLElement, name: string) {
    await userEvent.click(within(panel).getByLabelText("What for"));
    await userEvent.click(await screen.findByRole("option", { name }));
  }

  it("asks for litres on fuel only, and drops them when the cost is for something else", async () => {
    const client = recordingClient(posted);
    const { panel } = openExpense(client);
    await userEvent.type(within(panel).getByLabelText("Amount"), "20000");
    await userEvent.type(within(panel).getByLabelText("Litres"), "25");
    await pickCategory(panel, "Tolls");
    expect(within(panel).queryByLabelText("Litres")).toBeNull();
    await pickCategory(panel, "Fuel");
    expect((within(panel).getByLabelText("Litres") as HTMLInputElement).value).toBe("");
    await userEvent.type(within(panel).getByLabelText("Litres"), "30");
    await pickCategory(panel, "Tolls");
    await userEvent.click(within(panel).getByRole("button", { name: "Record the expense" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(recordExpensePayload.parse(client.seen[0]!.payload).litres).toBeUndefined();
  });

  it("asks for none on revenue", () => {
    const { panel } = openExpense(recordingClient(posted), { initialDirection: "REVENUE" });
    expect(within(panel).queryByLabelText("Litres")).toBeNull();
  });

  it("warns above the truck's tank and still sends the litres", async () => {
    const client = recordingClient(posted);
    const { panel, onRecorded } = openExpense(client);
    await userEvent.type(within(panel).getByLabelText("Amount"), "20000");
    await userEvent.type(within(panel).getByLabelText("Litres"), "450");
    expect(await within(panel).findByText(/More than the tank holds \(400\sL\)/)).toBeTruthy();
    await userEvent.click(within(panel).getByRole("button", { name: "Record the expense" }));
    await waitFor(() => expect(onRecorded).toHaveBeenCalledOnce());
    expect(client.seen[0]).toMatchObject({ name: "record-expense", version: 4, payload: { litres: 450 } });
  });
});

describe("RecordEntryForm: the supplier from the list (#754)", () => {
  const SUPPLIER_ID = "00000000-0000-4000-8000-000000000080";

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            items: [supplierRow({ id: SUPPLIER_ID, displayName: "Garage Central Bonabéri" })],
            nextCursor: null,
          }),
          { status: 200 },
        ),
      ),
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it("sends record-expense with the picked supplier's id and no typed payee", async () => {
    const client = recordingClient(posted);
    const onRecorded = vi.fn();
    inPanel(
      <RecordEntryForm
        surface="panel"
        lockDirection
        pinnedAssetId={ASSET_ID}
        defaultCategoryCode="REPAIRS"
        defaultBranchCode="DLA"
        client={client}
        onRecorded={onRecorded}
        onDismiss={vi.fn()}
      />,
    );
    const panel = screen.getByRole("dialog", { name: "Record expense" });
    // The free text gives way to the list on an expense.
    expect(within(panel).queryByLabelText("Paid to")).toBeNull();

    await userEvent.type(within(panel).getByLabelText("Amount"), "85000");
    await userEvent.click(within(panel).getByRole("button", { name: /More details/ }));
    await userEvent.click(within(panel).getByRole("combobox", { name: "Supplier" }));
    await userEvent.click(await screen.findByRole("option", { name: /Garage Central Bonabéri/ }));
    expect(within(panel).getByRole("combobox", { name: "Supplier" }).textContent).toContain("Garage Central Bonabéri");
    await userEvent.click(within(panel).getByRole("button", { name: "Record the expense" }));

    await waitFor(() => expect(onRecorded).toHaveBeenCalledOnce());
    const sent = client.seen[0] as Seen & { version: number };
    expect(sent).toMatchObject({ name: "record-expense", version: 4 });
    const payload = recordExpensePayload.parse(sent.payload);
    expect(payload.supplierId).toBe(SUPPLIER_ID);
    expect(payload.counterpartyName).toBeUndefined();
  });

  it("keeps the free-text payer on revenue, sent through record-revenue v1", async () => {
    const client = recordingClient(posted);
    inPanel(
      <RecordEntryForm
        surface="panel"
        lockDirection
        initialDirection="REVENUE"
        pinnedAssetId={ASSET_ID}
        defaultCategoryCode="FUEL"
        defaultBranchCode="DLA"
        client={client}
        onRecorded={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    const panel = screen.getByRole("dialog", { name: "Record revenue" });
    expect(within(panel).queryByRole("combobox", { name: "Supplier" })).toBeNull();
    await userEvent.type(within(panel).getByLabelText("Received from"), "Brasseries du Cameroun");
    await userEvent.type(within(panel).getByLabelText("Amount"), "300000");
    await userEvent.click(within(panel).getByRole("button", { name: "Record the revenue" }));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({
      name: "record-revenue",
      version: 1,
      payload: { counterpartyName: "Brasseries du Cameroun" },
    });
  });
});
