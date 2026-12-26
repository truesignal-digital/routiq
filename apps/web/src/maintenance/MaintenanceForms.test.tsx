// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AssetAttentionResponse, AssetDetail, IssueListItem, ModuleCode, Role } from "@routiq/contracts";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { assetDetailQueryKey } from "../assets/useAssetDetail.js";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import type { CommandClient, SubmitResult } from "../commands/client.js";
import { i18n } from "../i18n/index.js";
import { CompleteWorkOrderForm, CreateWorkOrderForm, ReleaseForm } from "./MaintenanceDialogs.js";
import { assetAttentionQueryOptions } from "../vehicle/useVehicle.js";
import { ReportIssueForm } from "./ReportProblemForm.js";

const mocks = vi.hoisted(() => ({ toastAdd: vi.fn(), useIssues: vi.fn(), workOrder: undefined as unknown }));

vi.mock("@/components/ui/toast.js", () => ({ toast: { add: mocks.toastAdd } }));
vi.mock("./useMaintenance.js", () => ({
  maintenanceQueryKey: (slug: string | undefined) => ["ws", slug, "maintenance"],
  useIssues: mocks.useIssues,
  useWorkOrder: () => ({ data: mocks.workOrder, isError: false }),
  useWorkOrders: () => ({ data: undefined }),
}));

const ASSET_ID = "00000000-0000-4000-8000-000000000004";
const ISSUE_ID = "00000000-0000-4000-8000-000000000080";
const sessionIdentity = { username: "paul", workspaceSlug: "sotrafret" };

const openIssue: IssueListItem = {
  id: ISSUE_ID,
  number: 3,
  asset: { id: ASSET_ID, assetCode: "DLA-T-001", registrationNumber: "LT 123 AB" },
  branch: { id: "00000000-0000-4000-8000-0000000000b1", code: "DLA", name: "Douala" },
  description: "Brakes squeal on the descent",
  safetyCritical: true,
  category: "Brakes",
  reportedAt: "2026-09-24T07:00:00.000Z",
  reportedBy: { principalId: null, displayName: null, scope: "WORKSPACE" },
  takenBy: null,
  takenAt: null,
  offRoad: { since: "2026-09-24T07:00:00.000Z", until: null },
  sentBack: null,
  closedBy: null,
  status: "OPEN",
  resolvedAt: null,
  resolutionNote: null,
  dismissedAt: null,
  dismissReason: null,
  workOrders: [],
  assetUnavailable: true,
  rowVersion: 2,
};

type Seen = {
  name: string;
  payload: Record<string, unknown>;
  envelope: { expectedVersion?: number };
};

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

const committed: SubmitResult = {
  ok: true,
  outcome: { commandId: "c1", recordId: "r1", rowVersion: 1, warnings: [], idempotentReplay: false },
};

function inPanel(node: ReactNode, queryClient = new QueryClient()) {
  return render(
    <QueryClientProvider client={queryClient}>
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
  mocks.workOrder = undefined;
  sessionStore.save({
    ...sessionIdentity,
    token: "token",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  mocks.useIssues.mockReturnValue({ data: { pages: [{ items: [openIssue], nextCursor: null }] } });
});

afterEach(() => {
  sessionStore.logout(sessionIdentity);
  cleanup();
});

describe("maintenance forms pinned to one vehicle", () => {
  it("files an issue against the pinned vehicle, with no picker to change it", async () => {
    const client = recordingClient(committed);
    const onDismiss = vi.fn();
    inPanel(
      <ReportIssueForm
        surface="panel"
        pinnedAssetId={ASSET_ID}
        pinnedAssetLabel="DLA-T-001 · Mercedes Actros"
        client={client}
        onDismiss={onDismiss}
      />,
    );

    const panel = screen.getByRole("dialog", { name: "Report a problem" });
    expect(within(panel).getByText("DLA-T-001 · Mercedes Actros")).toBeTruthy();
    expect(within(panel).queryByRole("combobox", { name: "Asset" })).toBeNull();

    await userEvent.type(within(panel).getByLabelText("What is wrong?"), "Left mirror cracked");
    await userEvent.click(within(panel).getByRole("radio", { name: "Yes" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Report the problem" }));

    await waitFor(() => expect(onDismiss).toHaveBeenCalledOnce());
    expect(client.seen[0]!.name).toBe("report-issue");
    expect(client.seen[0]!.payload).toMatchObject({
      assetId: ASSET_ID,
      description: "Left mirror cracked",
      safetyCritical: false,
    });
  });

  it("offers the pinned vehicle's own open issues to a new work order", async () => {
    const client = recordingClient(committed);
    inPanel(
      <CreateWorkOrderForm
        surface="panel"
        pinnedAssetId={ASSET_ID}
        pinnedAssetLabel="DLA-T-001"
        client={client}
        onDismiss={vi.fn()}
      />,
    );

    // Loaded for this vehicle alone, across every branch the member can see.
    expect(mocks.useIssues).toHaveBeenCalledWith(
      { assetId: ASSET_ID, status: "OPEN", branchId: "ALL" },
      { enabled: true },
    );
    await userEvent.type(screen.getByLabelText("What has to be repaired?"), "Replace pads");
    await userEvent.click(screen.getByRole("button", { name: /More details/ }));
    await userEvent.click(screen.getByRole("radio", { name: "Brakes squeal on the descent" }));
    // The approval limit is read against the cost: without one nothing is sent.
    await userEvent.click(screen.getByRole("button", { name: "Plan the repair" }));
    expect(await screen.findByText("This field is required.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Expected cost"));
    expect(client.seen).toHaveLength(0);
    await userEvent.type(screen.getByLabelText("Expected cost"), "85000");
    await userEvent.click(screen.getByRole("button", { name: "Plan the repair" }));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.payload).toMatchObject({
      assetId: ASSET_ID,
      issueId: ISSUE_ID,
      description: "Replace pads",
      expectedCostMinor: 85000,
    });
  });

  it("writes the chosen problem's own words, and takes them back when none is chosen", async () => {
    inPanel(
      <CreateWorkOrderForm
        surface="panel"
        pinnedAssetId={ASSET_ID}
        pinnedAssetLabel="DLA-T-001"
        client={recordingClient(committed)}
        onDismiss={vi.fn()}
      />,
    );
    const what = screen.getByLabelText("What has to be repaired?") as HTMLTextAreaElement;
    expect(what.value).toBe("");
    await userEvent.click(screen.getByRole("button", { name: /More details/ }));
    await userEvent.click(screen.getByRole("radio", { name: "Brakes squeal on the descent" }));
    await waitFor(() => expect(what.value).toBe("Brakes squeal on the descent"));
    await userEvent.click(screen.getByRole("radio", { name: "No reported problem" }));
    await waitFor(() => expect(what.value).toBe(""));
  });
});

describe("ReleaseForm on the override path", () => {
  it("needs a reason and quotes the grounding issue's version, citing no work order", async () => {
    const client = recordingClient(committed);
    inPanel(
      <ReleaseForm
        surface="panel"
        subject={{
          kind: "override",
          assetId: ASSET_ID,
          issue: { id: ISSUE_ID, rowVersion: 5, description: "Brakes squeal on the descent" },
        }}
        client={client}
        onDismiss={vi.fn()}
      />,
    );

    const submit = screen.getByRole("button", { name: "Put back on the road" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(screen.getByText("Brakes squeal on the descent")).toBeTruthy();

    await userEvent.type(
      screen.getByLabelText("Why the vehicle goes back without a repair"),
      "Pads checked on the spot, within tolerance",
    );
    await userEvent.click(submit);

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.name).toBe("release-asset-to-service");
    expect(client.seen[0]!.payload).toEqual({
      assetId: ASSET_ID,
      overrideReason: "Pads checked on the spot, within tolerance",
    });
    expect(client.seen[0]!.envelope.expectedVersion).toBe(5);
  });

  it("warns about a paper that has expired, and still lets the vehicle go", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    const paper = { documentTypeLabelFr: "Assurance", documentTypeLabelEn: "Insurance", documentNumber: null };
    queryClient.setQueryData(assetAttentionQueryOptions(sessionIdentity.workspaceSlug, ASSET_ID).queryKey, {
      items: [
        { code: "DOCUMENT_EXPIRED", subject: { type: "asset_document", id: "d1" }, params: { ...paper, expiresAt: "2026-09-01" } },
        { code: "DOCUMENT_EXPIRING", subject: { type: "asset_document", id: "d2" }, params: { ...paper, expiresAt: "2026-10-01" } },
      ],
    } as unknown as AssetAttentionResponse);
    const client = recordingClient(committed);
    inPanel(
      <ReleaseForm
        surface="panel"
        subject={{ kind: "override", assetId: ASSET_ID, issue: { id: ISSUE_ID, rowVersion: 5, description: "Brakes squeal" } }}
        client={client}
        onDismiss={vi.fn()}
      />,
      queryClient,
    );
    expect(screen.getAllByText(/expired on/).map((note) => note.textContent)).toEqual([
      "Insurance expired on 1 September 2026. Renew it before the vehicle leaves.",
    ]);
    await userEvent.type(screen.getByLabelText("Why the vehicle goes back without a repair"), "Pads checked on the spot");
    await userEvent.click(screen.getByRole("button", { name: "Put back on the road" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
  });
});

/** The odometer every form that touches a vehicle asks for (#755). */
describe("the odometer on the workshop and problem forms", () => {
  // Trips off: the workshop still reads the odometer.
  const NO_TRIPS: ModuleCode[] = ["CORE", "ASSETS", "MAINTENANCE", "FINANCE"];

  function me(role: Role): MeContext {
    return {
      workspaceId: "11111111-1111-4111-8111-111111111111",
      principalId: "22222222-2222-4222-8222-222222222222",
      principalType: "HUMAN",
      membershipId: "33333333-3333-4333-8333-333333333333",
      role,
      branchScope: "ALL",
      enabledModules: NO_TRIPS,
      enabledPresets: ["TRUCKING"],
      timezone: "Africa/Douala",
      displayName: "Awa Ndiaye",
      workspaceName: "Sotrafret",
    };
  }

  function asVehicle(role: Role, node: ReactNode) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    queryClient.setQueryData(assetDetailQueryKey(sessionIdentity.workspaceSlug, ASSET_ID), {
      id: ASSET_ID,
      availability: { state: "AVAILABLE" },
      lastReading: { readingType: "ODOMETER", value: 101_200 },
    } as unknown as AssetDetail);
    return render(
      <QueryClientProvider client={queryClient}>
        <MeCtx.Provider value={me(role)}>
          <Sheet open>
            <SheetContent>{node}</SheetContent>
          </Sheet>
        </MeCtx.Provider>
      </QueryClientProvider>,
    );
  }

  it("opens a work order with the last reading shown, and saves the new reading with it, Trips off", async () => {
    const client = recordingClient(committed);
    asVehicle(
      "TECHNICIAN",
      <CreateWorkOrderForm surface="panel" pinnedAssetId={ASSET_ID} client={client} onDismiss={vi.fn()} />,
    );
    expect(await screen.findByText("Last reading: 101 200 km")).toBeTruthy();
    await userEvent.type(screen.getByLabelText("What has to be repaired?"), "Oil change");
    await userEvent.type(screen.getByLabelText("Expected cost"), "0");
    await userEvent.type(screen.getByLabelText("Km reading"), "101500");
    await userEvent.click(screen.getByRole("button", { name: "Plan the repair" }));

    await waitFor(() => expect(client.seen).toHaveLength(2));
    expect(client.seen.map((submission) => submission.name)).toEqual(["create-work-order", "record-meter-reading"]);
    expect(client.seen[1]!.payload).toMatchObject({
      assetId: ASSET_ID,
      readingType: "ODOMETER",
      value: 101_500,
      source: "WORK_ORDER",
    });
  });

  it("warns under a reading lower than the last one, and still saves it", async () => {
    const client = recordingClient(committed);
    asVehicle(
      "DRIVER",
      <ReportIssueForm surface="panel" pinnedAssetId={ASSET_ID} client={client} onDismiss={vi.fn()} />,
    );
    await userEvent.type(await screen.findByLabelText("Km reading"), "100000");
    expect(screen.getByText("The reading is lower than the previous one")).toBeTruthy();
    await userEvent.type(screen.getByLabelText("What is wrong?"), "Tyre worn");
    await userEvent.click(screen.getByRole("radio", { name: "Yes" }));
    await userEvent.click(screen.getByRole("button", { name: "Report the problem" }));

    await waitFor(() => expect(client.seen).toHaveLength(2));
    expect(client.seen[1]!.payload).toMatchObject({ value: 100_000, source: "MANUAL" });
  });

  it("sends no reading when the odometer is left empty", async () => {
    const client = recordingClient(committed);
    asVehicle(
      "DRIVER",
      <ReportIssueForm surface="panel" pinnedAssetId={ASSET_ID} client={client} onDismiss={vi.fn()} />,
    );
    await userEvent.type(await screen.findByLabelText("What is wrong?"), "Tyre worn");
    await userEvent.click(screen.getByRole("radio", { name: "Yes" }));
    await userEvent.click(screen.getByRole("button", { name: "Report the problem" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.name).toBe("report-issue");
  });

  it("asks for the odometer when closing a work order, once its costs are read", async () => {
    mocks.workOrder = {
      id: "wo-1",
      number: 4,
      description: "Brakes",
      status: "APPROVED",
      asset: openIssue.asset,
      issue: null,
      costLines: [],
      pendingCostLines: [],
      refusedCostLines: [],
      otherBranchesCostMinor: 0,
    };
    asVehicle(
      "TECHNICIAN",
      <CompleteWorkOrderForm
        surface="panel"
        workOrder={{ id: "wo-1", number: 4, assetId: ASSET_ID, status: "APPROVED", issueId: null, rowVersion: 3 }}
        client={recordingClient(committed)}
        onDismiss={vi.fn()}
      />,
    );
    expect(await screen.findByLabelText("Km reading")).toBeTruthy();
    expect(screen.getByText("Last reading: 101 200 km")).toBeTruthy();
  });

  it("does not offer the odometer to a role that cannot record readings", async () => {
    for (const role of ["CASHIER", "FINANCE"] as const) {
      const view = asVehicle(
        role,
        <ReportIssueForm surface="panel" pinnedAssetId={ASSET_ID} client={recordingClient(committed)} onDismiss={vi.fn()} />,
      );
      await screen.findByLabelText("What is wrong?");
      expect(screen.queryByLabelText("Km reading"), role).toBeNull();
      view.unmount();
    }
  });
});
