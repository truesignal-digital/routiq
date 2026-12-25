// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CommandResult, NextStepResponse, WorkOrderDetail } from "@routiq/contracts";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FormDialog } from "@/components/command-form.js";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { assetDetailQueryKey } from "../assets/useAssetDetail.js";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import type { CommandClient, SubmitResult } from "../commands/client.js";
import { i18n } from "../i18n/index.js";
import { openSelect } from "../test-select.js";
import { workspaceToday } from "../lib/workspace-day.js";
import { CompleteWorkOrderForm, type WorkOrderRef } from "./MaintenanceDialogs.js";

const mocks = vi.hoisted(() => ({
  toastAdd: vi.fn(),
  detail: undefined as unknown,
  open: [] as unknown[],
  upload: vi.fn(),
}));

vi.mock("@/components/ui/toast.js", () => ({ toast: { add: mocks.toastAdd } }));
vi.mock("./useMaintenance.js", async (actual) => ({
  ...(await actual<typeof import("./useMaintenance.js")>()),
  maintenanceQueryKey: (slug: string | undefined) => ["ws", slug, "maintenance"],
  useIssues: () => ({ data: { pages: [] } }),
  useWorkOrder: () => ({ data: mocks.detail, isPending: false, isError: false }),
  useWorkOrders: () => ({ data: { pages: [{ items: mocks.open }] } }),
}));
vi.mock("../categories/useCategories.js", () => ({
  useCategories: () => ({
    data: [
      { code: "REPAIRS", labelFr: "Réparations", labelEn: "Repairs" },
      { code: "TYRES", labelFr: "Pneumatiques", labelEn: "Tyres" },
    ],
    isSuccess: true,
    isPending: false,
    isError: false,
  }),
}));
vi.mock("../suppliers/useSuppliers.js", async (actual) => ({
  ...(await actual<typeof import("../suppliers/useSuppliers.js")>()),
  useSuppliers: () => ({
    data: { pages: [{ items: [{ id: "00000000-0000-4000-8000-0000000000d1", displayName: "Garage Akwa", kind: "GARAGE" }] }] },
    isPending: false,
    isError: false,
  }),
}));
vi.mock("../artifacts/upload.js", () => ({
  uploadArtifact: mocks.upload,
  downscaleImage: async (file: File) => file,
}));

const WORK_ORDER_ID = "00000000-0000-4000-8000-0000000000a1";
const GARAGE_ID = "00000000-0000-4000-8000-0000000000d1";
const ASSET_ID = "00000000-0000-4000-8000-000000000004";
const sessionIdentity = { username: "boris", workspaceSlug: "ngwa" };

const ref: WorkOrderRef = {
  id: WORK_ORDER_ID,
  number: 7,
  assetId: ASSET_ID,
  status: "APPROVED",
  issueId: null,
  rowVersion: 3,
};

function makeDetail(overrides: Partial<WorkOrderDetail> = {}): WorkOrderDetail {
  return {
    id: WORK_ORDER_ID,
    number: 7,
    status: "APPROVED",
    description: "Freins avant",
    asset: { id: ASSET_ID, assetCode: "VH003", registrationNumber: "LT 482 AB" },
    branch: { id: "00000000-0000-4000-8000-0000000000b1", code: "DLA", name: "Douala" },
    expectedCostMinor: 45_000,
    actualCostMinor: null,
    declaredCostMinor: null,
    costOutcome: null,
    costToCome: null,
    currency: "XAF",
    issue: null,
    createdAt: "2026-09-29T08:00:00.000Z",
    completedAt: null,
    cancelledAt: null,
    rejectedAt: null,
    rejectedBy: null,
    rowVersion: 3,
    createdBy: { principalId: null, displayName: null, scope: "WORKSPACE" },
    completedBy: null,
    summary: null,
    cancelReason: null,
    rejectReason: null,
    completionRejectReason: null,
    sentBack: null,
    takenBy: { principalId: null, displayName: null, scope: "WORKSPACE" },
    resolveLinkedIssue: false,
    createdByCommandId: "00000000-0000-4000-8000-0000000000c1",
    chronologie: [],
    costLines: [],
    pendingCostLines: [],
    refusedCostLines: [],
    otherBranchesCostMinor: 0,
    ...overrides,
  };
}

const costLine = (entryId: string, amountMinor: number) => ({
  postingId: entryId.replace(/.$/, "f"),
  entryId,
  entryNumber: "DLA-2026-00007",
  description: null,
  amountMinor,
  currency: "XAF",
  economicDate: "2026-09-29",
  entryStatus: "POSTED" as const,
});

function me(role: MeContext["role"], modules: MeContext["enabledModules"] = ["CORE", "FINANCE", "MAINTENANCE"]): MeContext {
  return {
    workspaceId: "00000000-0000-4000-8000-000000000001",
    principalId: "00000000-0000-4000-8000-000000000002",
    principalType: "HUMAN",
    membershipId: "00000000-0000-4000-8000-000000000003",
    displayName: "Sali Ahmadou",
    workspaceName: "Transports Ngwa",
    timezone: "Africa/Douala",
    role,
    branchScope: "ALL",
    enabledModules: modules,
    enabledPresets: ["TRUCKING"],
  };
}

type Seen = {
  name: string;
  version: number;
  payload: Record<string, unknown>;
  envelope: { expectedVersion?: number; sourceArtifactIds?: string[] };
};

function recordingClient(outcome: Partial<CommandResult> = {}): CommandClient & { seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    seen,
    submit: async (submission) => {
      seen.push(submission as Seen);
      const result: SubmitResult = {
        ok: true,
        outcome: {
          commandId: "c1",
          recordId: WORK_ORDER_ID,
          rowVersion: 4,
          recordStatus: "COMPLETED",
          warnings: [],
          idempotentReplay: false,
          ...outcome,
        },
      };
      return result;
    },
  };
}

function renderForm(client: CommandClient, viewer: MeContext = me("ADMIN"), workOrder = ref) {
  const onDismiss = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MeCtx.Provider value={viewer}>
        <Sheet open>
          <SheetContent>
            <CompleteWorkOrderForm
              surface="panel"
              workOrder={workOrder}
              client={client}
              onDismiss={onDismiss}
            />
          </SheetContent>
        </Sheet>
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
  return { panel: screen.getByRole("dialog"), onDismiss };
}

/** "Who paid?", asked once whatever the number of amounts (ADR-0019). */
const cashDeskPaid = async (panel: HTMLElement, given = "1000000") => {
  await userEvent.click(within(panel).getByRole("radio", { name: /^The cash desk/ }));
  await userEvent.type(within(panel).getByLabelText("How much cash were you given?"), given);
};

const submitButton = (panel: HTMLElement) => within(panel).getByRole("button", { name: "Finish the repair" });

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.detail = makeDetail();
  mocks.upload.mockResolvedValue({ ok: true });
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

describe("closing a work order with nothing recorded", () => {
  it("asks for one amount, shows the expected cost as a hint and never as the value", async () => {
    const client = recordingClient();
    const { panel } = renderForm(client);

    const amount = within(panel).getByLabelText("How much did the repair cost?");
    expect((amount as HTMLInputElement).value).toBe("");
    expect(within(panel).getByText(/Expected: .*45.000/)).toBeTruthy();
    // Everything else is pre-filled: the repair category and today.
    expect(within(panel).getByText(/Repairs · /)).toBeTruthy();
    // Closing with no choice is not possible.
    expect(submitButton(panel).hasAttribute("disabled")).toBe(true);

    await userEvent.type(amount, "50000");
    await cashDeskPaid(panel);
    await userEvent.click(submitButton(panel));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    const [sent] = client.seen;
    expect(sent).toMatchObject({ name: "complete-work-order", version: 4 });
    expect(sent!.envelope.expectedVersion).toBe(3);
    expect(sent!.payload).toMatchObject({
      workOrderId: WORK_ORDER_ID,
      costOutcome: "LINES",
      costLines: [
        {
          categoryCode: "REPAIRS",
          // XAF has exponent 0: 50 000 francs are 50 000 minor units.
          amountMinor: 50_000,
          economicDate: workspaceToday("Africa/Douala"),
        },
      ],
    });
    expect("actualCostMinor" in sent!.payload).toBe(false);
  });

  // #639: the cost is dated the workspace's today, not the phone's.
  it("dates the cost on the workspace's day when the device is still on the day before", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Noon UTC on 30 September: 1 October already at UTC+14, still 30 September on the device.
    vi.setSystemTime(new Date("2026-09-30T12:00:00Z"));
    try {
      const client = recordingClient();
      const { panel } = renderForm(client, { ...me("ADMIN"), timezone: "Pacific/Kiritimati" });
      await userEvent.type(within(panel).getByLabelText("How much did the repair cost?"), "50000");
      await cashDeskPaid(panel);
      await userEvent.click(submitButton(panel));
      await waitFor(() => expect(client.seen).toHaveLength(1));
      expect(client.seen[0]!.payload).toMatchObject({
        costLines: [{ economicDate: "2026-10-01" }],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["No cost", "NO_COST"],
    ["Invoice not received yet", "INVOICE_PENDING"],
  ] as const)("closes with %s in one tap", async (label, costOutcome) => {
    const client = recordingClient();
    const { panel } = renderForm(client);

    await userEvent.click(within(panel).getByRole("button", { name: label }));
    expect(within(panel).queryByLabelText("How much did the repair cost?")).toBeNull();
    await userEvent.click(submitButton(panel));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.payload).toMatchObject({ costOutcome, costLines: [] });
  });

  it("goes back to the amount after picking an alternative", async () => {
    const { panel } = renderForm(recordingClient());
    await userEvent.click(within(panel).getByRole("button", { name: "No cost" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Enter an amount" }));
    expect(within(panel).getByLabelText("How much did the repair cost?")).toBeTruthy();
    expect(submitButton(panel).hasAttribute("disabled")).toBe(true);
  });

  it("adds a second line with its own category and note", async () => {
    const client = recordingClient();
    const { panel } = renderForm(client);

    await userEvent.type(within(panel).getByLabelText("How much did the repair cost?"), "30000");
    await userEvent.click(within(panel).getByRole("button", { name: "Add another cost" }));
    const second = within(panel).getAllByTestId("cost-line")[1]!;
    await openSelect(userEvent.setup(), within(second).getByRole("combobox"));
    await userEvent.click(await screen.findByRole("option", { name: "Tyres" }));
    await userEvent.type(within(second).getByLabelText("Amount"), "20000");
    await userEvent.type(within(second).getByLabelText("Detail"), "Pneu avant");
    await cashDeskPaid(panel);
    await userEvent.click(submitButton(panel));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    const lines = client.seen[0]!.payload["costLines"] as Array<Record<string, unknown>>;
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatchObject({ categoryCode: "TYRES", amountMinor: 20_000, note: "Pneu avant" });
    expect(lines[0]!["entryId"]).not.toBe(lines[1]!["entryId"]);
  });

  it("offers the phone's camera for the receipt, as a driver's form does", () => {
    const { panel } = renderForm(recordingClient());
    expect(within(panel).getByRole("button", { name: /Take a photo/ })).toBeTruthy();
    expect(panel.querySelector("input[capture]")).toBeTruthy();
  });

  it("sends the receipt photo with its line and on the envelope", async () => {
    const client = recordingClient();
    const { panel } = renderForm(client);

    await userEvent.type(within(panel).getByLabelText("How much did the repair cost?"), "50000");
    await userEvent.upload(
      within(panel).getByLabelText("Add a photo or a file"),
      new File(["receipt"], "recu.jpg", { type: "image/jpeg" }),
    );
    await waitFor(() => expect(mocks.upload).toHaveBeenCalled());
    await cashDeskPaid(panel);
    await waitFor(() => expect(submitButton(panel).hasAttribute("disabled")).toBe(false));
    await userEvent.click(submitButton(panel));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    const photoId = mocks.upload.mock.calls[0]![0] as string;
    expect(client.seen[0]!.envelope.sourceArtifactIds).toEqual([photoId]);
    expect(client.seen[0]!.payload).toMatchObject({
      costLines: [{ evidenceArtifactIds: [photoId] }],
    });
  });
});

describe("who paid for the repair (#891)", () => {
  const withStock = ["CORE", "FINANCE", "MAINTENANCE", "INVENTORY"] as const;
  const tile = (panel: HTMLElement, name: RegExp) => within(panel).getByRole("radio", { name });

  it("keeps the close shut until it is answered, then sends one answer for every amount", async () => {
    const client = recordingClient();
    const { panel } = renderForm(client, me("TECHNICIAN"));
    await userEvent.type(within(panel).getByLabelText("How much did the repair cost?"), "30000");
    expect(submitButton(panel).hasAttribute("disabled")).toBe(true);
    await userEvent.click(tile(panel, /^Me/));
    await userEvent.click(within(panel).getByRole("button", { name: "Add another cost" }));
    const second = within(panel).getAllByTestId("cost-line")[1]!;
    await userEvent.type(within(second).getByLabelText("Amount"), "5000");
    expect(within(panel).getByText(/35.000.*/, { selector: "[role=status]" })).toBeTruthy();
    await userEvent.click(submitButton(panel));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.payload).toMatchObject({ settlement: { paidBy: "PERSON" } });
  });

  it("says what is still missing while the button is off", async () => {
    const { panel } = renderForm(recordingClient(), me("TECHNICIAN"));
    expect(within(panel).getByText("Enter how much the repair cost.")).toBeTruthy();
    await userEvent.type(within(panel).getByLabelText("How much did the repair cost?"), "30000");
    expect(within(panel).getByText("Say who paid.")).toBeTruthy();
    await userEvent.click(tile(panel, /^The cash desk/));
    expect(within(panel).getByText("Enter how much cash you were given.")).toBeTruthy();
    await userEvent.type(within(panel).getByLabelText("How much cash were you given?"), "30000");
    expect(within(panel).queryByText("Enter how much cash you were given.")).toBeNull();
    expect(submitButton(panel).hasAttribute("disabled")).toBe(false);
  });

  it("names the truck and the repair under the title, and asks the optional words last", () => {
    const { panel } = renderForm(recordingClient());
    expect(document.getElementById(panel.getAttribute("aria-describedby")!)?.textContent).toMatch(/ · /);
    const cost = within(panel).getByLabelText("How much did the repair cost?");
    const words = within(panel).getByLabelText("What was done");
    expect(cost.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("has no optional box to put the cursor in while the repair still loads", () => {
    mocks.detail = undefined;
    const { panel } = renderForm(recordingClient());
    expect(within(panel).queryByRole("textbox")).toBeNull();
  });

  it("offers to name the garage that was already paid, and sends it with the cost", async () => {
    const client = recordingClient();
    const { panel } = renderForm(client, me("TECHNICIAN"));
    await userEvent.type(within(panel).getByLabelText("How much did the repair cost?"), "30000");
    await userEvent.click(tile(panel, /^Me/));
    const garage = within(panel).getByRole("combobox", { name: "Which garage?" });
    await userEvent.click(garage);
    await userEvent.click(await screen.findByRole("option", { name: /Garage Akwa/ }));
    await userEvent.click(submitButton(panel));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({
      version: 4,
      payload: { settlement: { paidBy: "PERSON" }, supplierId: GARAGE_ID },
    });
  });

  it("says nothing about payment when nothing was spent", async () => {
    const client = recordingClient();
    const { panel } = renderForm(client);
    await userEvent.click(tile(panel, /^Me/));
    await userEvent.click(within(panel).getByRole("button", { name: "No cost" }));
    expect(within(panel).queryByRole("radio", { name: /^Me/ })).toBeNull();
    await userEvent.click(submitButton(panel));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect("settlement" in client.seen[0]!.payload).toBe(false);
  });

  it("offers our store only where parts are kept, and leaves the form as it was", async () => {
    const { panel } = renderForm(recordingClient(), me("TECHNICIAN"));
    expect(within(panel).queryByRole("button", { name: /^Our store/ })).toBeNull();
    cleanup();

    const { panel: stocked } = renderForm(recordingClient(), me("TECHNICIAN", [...withStock]));
    await userEvent.type(within(stocked).getByLabelText("How much did the repair cost?"), "30000");
    await userEvent.click(within(stocked).getByRole("button", { name: /^Our store/ }));
    const parts = (await screen.findAllByRole("dialog", { hidden: true })).at(-1)!;
    expect(parts).not.toBe(stocked);
    await userEvent.click(within(parts).getByRole("button", { name: "Cancel" }));
    expect(
      (within(stocked).getByLabelText("How much did the repair cost?") as HTMLInputElement).value.replace(/\D/g, ""),
    ).toBe("30000");
  });
});

describe("closing a work order with costs already recorded", () => {
  beforeEach(() => {
    mocks.detail = makeDetail({
      costLines: [
        costLine("00000000-0000-4000-8000-0000000000e1", 250_000),
        costLine("00000000-0000-4000-8000-0000000000e2", 60_000),
      ],
    });
  });

  it("shows them first and adds nothing unless asked", async () => {
    const client = recordingClient();
    const { panel } = renderForm(client);

    expect(within(panel).getByText(/Already recorded: .*310.000.*\(2 lines\)/)).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "No, that's all" }).getAttribute("aria-pressed"),
    ).toBe("true");
    // "No cost" would contradict the books.
    expect(within(panel).queryByRole("button", { name: "No cost" })).toBeNull();
    expect(within(panel).queryByLabelText("Amount to add")).toBeNull();

    await userEvent.click(submitButton(panel));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.payload).toMatchObject({ costOutcome: "LINES", costLines: [] });
  });

  it("adds a cost on top when the closer says so", async () => {
    const client = recordingClient();
    const { panel } = renderForm(client);

    await userEvent.click(within(panel).getByRole("button", { name: "Yes, add a cost" }));
    expect(submitButton(panel).hasAttribute("disabled")).toBe(true);
    await userEvent.type(within(panel).getByLabelText("Amount to add"), "15000");
    await cashDeskPaid(panel);
    await userEvent.click(submitButton(panel));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.payload).toMatchObject({
      costOutcome: "LINES",
      costLines: [{ amountMinor: 15_000 }],
    });
  });
});

describe("who may put money on the close", () => {
  it("lets the workshop type the amount", () => {
    const { panel } = renderForm(recordingClient(), me("TECHNICIAN"));
    expect(within(panel).getByLabelText("How much did the repair cost?")).toBeTruthy();
  });

  it("offers only the two alternatives when the books are switched off, and makes no choice for the closer", async () => {
    const client = recordingClient();
    const { panel } = renderForm(client, me("ADMIN", ["CORE", "MAINTENANCE"]));

    expect(within(panel).queryByLabelText("How much did the repair cost?")).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Add another cost" })).toBeNull();
    expect(submitButton(panel).hasAttribute("disabled")).toBe(true);

    await userEvent.click(within(panel).getByRole("button", { name: "Invoice not received yet" }));
    await userEvent.click(submitButton(panel));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.payload).toMatchObject({ costOutcome: "INVOICE_PENDING" });
  });
});

describe("after the close", () => {
  it("says the cost waits for approval only when it does", async () => {
    const client = recordingClient({
      children: [{ entityType: "financial_entry", id: "e1", status: "SUBMITTED", warnings: [] }],
    });
    const { panel } = renderForm(client);
    await userEvent.type(within(panel).getByLabelText("How much did the repair cost?"), "450000");
    await cashDeskPaid(panel);
    await userEvent.click(submitButton(panel));

    await waitFor(() => expect(mocks.toastAdd).toHaveBeenCalled());
    expect(mocks.toastAdd.mock.calls[0]![0]).toMatchObject({
      title: "Repair finished. Its cost waits for a yes.",
    });
  });

  it("says only that the work is done when everything went through", async () => {
    const client = recordingClient({
      children: [{ entityType: "financial_entry", id: "e1", status: "POSTED", warnings: [] }],
    });
    const { panel } = renderForm(client);
    await userEvent.type(within(panel).getByLabelText("How much did the repair cost?"), "50000");
    await cashDeskPaid(panel);
    await userEvent.click(submitButton(panel));

    await waitFor(() => expect(mocks.toastAdd).toHaveBeenCalled());
    expect(mocks.toastAdd.mock.calls[0]![0]).toMatchObject({ title: "Repair finished" });
  });

  it.each([
    ["8 000 too much", "38000", /You have 8.000.FCFA to give back to the cash desk/],
    ["5 000 too little", "25000", /The cash desk owes you 5.000.FCFA/],
  ])("says what the money leaves: %s", async (_case, given, sentence) => {
    const { panel } = renderForm(recordingClient());
    await userEvent.type(within(panel).getByLabelText("How much did the repair cost?"), "30000");
    await cashDeskPaid(panel, given);
    await userEvent.click(submitButton(panel));
    await waitFor(() => expect(mocks.toastAdd).toHaveBeenCalled());
    expect(JSON.stringify(mocks.toastAdd.mock.calls[0]![0])).toMatch(sentence);
  });

  it("says nothing of the money while the cost waits for a yes", async () => {
    const client = recordingClient({
      children: [{ entityType: "financial_entry", id: "e1", status: "SUBMITTED", warnings: [] }],
    });
    const { panel } = renderForm(client);
    await userEvent.type(within(panel).getByLabelText("How much did the repair cost?"), "450000");
    await userEvent.click(within(panel).getByRole("radio", { name: /^Me/ }));
    await userEvent.click(submitButton(panel));
    await waitFor(() => expect(mocks.toastAdd).toHaveBeenCalled());
    expect(JSON.stringify(mocks.toastAdd.mock.calls[0]![0])).not.toContain("owes you");
  });

  it("says the work waits for approval when the close itself is held", async () => {
    const client = recordingClient({ recordStatus: "COMPLETION_SUBMITTED" });
    const { panel } = renderForm(client);
    await userEvent.click(within(panel).getByRole("button", { name: "No cost" }));
    await userEvent.click(submitButton(panel));

    await waitFor(() => expect(mocks.toastAdd).toHaveBeenCalled());
    expect(mocks.toastAdd.mock.calls[0]![0]).toMatchObject({
      title: "Repair finished. It waits for a yes.",
    });
  });
});

describe("who acts on a finished repair", () => {
  const asked: string[] = [];
  let answer: NextStepResponse;

  beforeEach(() => {
    asked.length = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (!url.startsWith("/v1/next-step?")) return new Response("{}", { status: 404 });
      asked.push(url);
      return Response.json(answer);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function renderOn(state: "GROUNDED" | "AVAILABLE", client: CommandClient, workOrder = ref) {
    const onDone = vi.fn();
    const onDismiss = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    queryClient.setQueryData(assetDetailQueryKey(sessionIdentity.workspaceSlug, ASSET_ID), {
      id: ASSET_ID,
      availability: { state },
      lastReading: null,
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MeCtx.Provider value={me("TECHNICIAN")}>
          <Sheet open>
            <SheetContent>
              <CompleteWorkOrderForm
                surface="panel"
                workOrder={workOrder}
                client={client}
                onDone={onDone}
                onDismiss={onDismiss}
              />
            </SheetContent>
          </Sheet>
        </MeCtx.Provider>
      </QueryClientProvider>,
    );
    return { panel: screen.getByRole("dialog"), onDone, onDismiss };
  }

  const costSubmitted = {
    children: [{ entityType: "financial_entry" as const, id: "e1", status: "SUBMITTED" as const, warnings: [] }],
  };

  it("names them before sending and stays open on them after", async () => {
    answer = {
      steps: [
        { kind: "DECIDE_ENTRY", people: [{ name: "Nadège E.", role: "FINANCE", isYou: false }], others: 0 },
        { kind: "RELEASE", people: [{ name: "Boris T.", role: "ADMIN", isYou: false }], others: 0 },
      ],
    };
    const { panel, onDone, onDismiss } = renderOn("GROUNDED", recordingClient(costSubmitted));
    // Nothing is asked until the closer said what the repair cost.
    expect(asked).toHaveLength(0);
    await userEvent.type(within(panel).getByLabelText("How much did the repair cost?"), "450000");
    await cashDeskPaid(panel);
    expect(await within(panel).findByText(/Nadège E\. \(Finance\) has to approve the cost before it is counted\./)).toBeTruthy();
    await waitFor(() => expect(asked.at(-1)).toContain("costLineMinor=450000"));
    expect(asked.at(-1)).toContain("vehicleStops=true");

    await userEvent.click(submitButton(panel));
    expect(await within(panel).findByText("Repair finished. Its cost waits for a yes.")).toBeTruthy();
    expect(within(panel).getByText("Nadège E. (Finance) has to approve the cost before it is counted.")).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: "Finish the repair" })).toBeNull();
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("sends the truck back on the road only once the closer says its problem is fixed", async () => {
    answer = { steps: [] };
    mocks.detail = makeDetail();
    const { panel } = renderOn("GROUNDED", recordingClient(), { ...ref, issueId: "00000000-0000-4000-8000-000000000080" });
    await userEvent.click(within(panel).getByRole("button", { name: "No cost" }));
    await waitFor(() => expect(asked.length).toBeGreaterThan(0));
    await userEvent.click(within(panel).getByRole("radio", { name: "No" }));
    expect(asked.join()).not.toContain("vehicleStops");
    await userEvent.click(within(panel).getByRole("radio", { name: "Yes" }));
    await waitFor(() => expect(asked.at(-1)).toContain("vehicleStops=true"));
  });

  it("names the repairs still open on the truck before it goes back on the road", async () => {
    answer = { steps: [] };
    mocks.detail = makeDetail();
    const asset = { id: ASSET_ID, assetCode: "VH001" };
    mocks.open = [
      { id: WORK_ORDER_ID, number: 7, description: "Clutch", asset },
      { id: "00000000-0000-4000-8000-0000000000a2", number: 4, description: "Tyres", asset },
    ];
    const { panel } = renderOn("GROUNDED", recordingClient(), { ...ref, issueId: "00000000-0000-4000-8000-000000000080" });
    expect(within(panel).queryByText(/^Still open on this vehicle/)).toBeNull();
    await userEvent.click(within(panel).getByRole("radio", { name: "Yes" }));
    expect(await within(panel).findByText("Still open on this vehicle: WO-0004 (Tyres).")).toBeTruthy();
    mocks.open = [];
  });

  it("asks before losing a choice that was only picked", async () => {
    answer = { steps: [] };
    mocks.detail = makeDetail();
    const onClose = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MeCtx.Provider value={me("TECHNICIAN")}>
          <FormDialog open onClose={onClose}>
            <CompleteWorkOrderForm surface="panel" workOrder={ref} client={recordingClient()} onDismiss={onClose} />
          </FormDialog>
        </MeCtx.Provider>
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "No cost" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("dialog", { name: "Discard this form?" })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("never answers for the closer whether the problem is fixed", async () => {
    answer = { steps: [] };
    mocks.detail = makeDetail();
    const client = recordingClient();
    const { panel } = renderOn("GROUNDED", client, { ...ref, issueId: "00000000-0000-4000-8000-000000000080" });
    await userEvent.click(within(panel).getByRole("button", { name: "No cost" }));
    await userEvent.click(submitButton(panel));

    expect(await within(panel).findByText("This field is required.")).toBeTruthy();
    expect(document.activeElement).toBe(within(panel).getByRole("radio", { name: "Yes" }));
    expect(client.seen).toHaveLength(0);
  });
});
