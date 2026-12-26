// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextStepResponse, TransferOrderDetail } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { transferInTransit, transferOrder } from "../test/transfer-order.js";
import { TransferOrderDetailScreen } from "./TransferOrderDetailScreen.js";

const search = vi.hoisted(() => ({ tab: undefined as string | undefined }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => vi.fn(),
  useParams: () => ({ transferId: "55555555-5555-4555-8555-555555555555" }),
  useSearch: ({ select }: { select: (value: typeof search) => unknown }) => select(search),
}));

vi.mock("../shell/record-crumb.js", () => ({ useRecordCrumb: () => undefined }));

const identity = { username: "transfer-test", workspaceSlug: "transfer-test" };
const viewer: MeContext = {
  workspaceId: "11111111-1111-4111-8111-111111111119",
  principalId: "someone-else",
  principalType: "HUMAN",
  membershipId: "33333333-3333-4333-8333-333333333333",
  role: "ADMIN",
  branchScope: "ALL",
  enabledModules: ["CORE", "INVENTORY"],
  enabledPresets: ["TRUCKING"],
  timezone: "Africa/Douala",
  displayName: "Paul Mbarga",
  workspaceName: "Sotrafret",
};

function show(transfer: TransferOrderDetail, me: Partial<MeContext> = {}, nextStep?: NextStepResponse) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) =>
      String(input).startsWith("/v1/transfer-orders/")
        ? new Response(JSON.stringify(transfer), { status: 200 })
        : nextStep !== undefined && String(input).startsWith("/v1/next-step")
          ? new Response(JSON.stringify(nextStep), { status: 200 })
          : new Response("{}", { status: 503 }),
    ),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeCtx.Provider value={{ ...viewer, ...me }}>
        <TransferOrderDetailScreen />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
}
const button = (name: string) => screen.queryByRole("button", { name });

describe("TransferOrderDetailScreen", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  beforeEach(() => sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" }));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(identity);
    search.tab = undefined;
  });

  it("asks a source manager to approve or reject", async () => {
    show(transferOrder());
    expect(await screen.findByText("You can approve it.")).toBeTruthy();
    expect(button("Approve")).toBeTruthy();
    expect(button("Reject")).toBeTruthy();
    expect(button("Dispatch")).toBeNull();
  });

  it("is titled by its route, with the number after what moves and who asked", async () => {
    show(transferOrder());
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Douala → Yaoundé");
    const page = document.body.textContent ?? "";
    expect(page.indexOf("Hervé Nkoulou")).toBeGreaterThan(page.indexOf("Filtre à huile"));
    expect(page.lastIndexOf("TO-0004")).toBeGreaterThan(page.indexOf("Hervé Nkoulou"));
  });

  it("names who has to approve, for a reader who cannot", async () => {
    show(transferOrder(), { principalId: transferOrder().requester.principalId! }, {
      steps: [
{ kind: "DECIDE_TRANSFER_ORDER", people: [{ name: "Boris T.", role: "ADMIN", isYou: false }], others: 0 },
      ],
    });
    expect(await screen.findByText(/Boris T\. \(Administrator\) has to approve it/)).toBeTruthy();
  });

  it("tells the approver which items the store cannot send", async () => {
    const [filters, tyres] = transferOrder().lines;
    const lines = [{ ...filters!, sourceAvailable: 6 }, tyres!];
    show(transferOrder({ lines }));
    expect(await screen.findByText("Filtre à huile: 10 requested, 6 available")).toBeTruthy();
    cleanup();
    show(transferOrder({ lines }), { principalId: transferOrder().requester.principalId! });
    await screen.findByText(/You asked for this transfer/);
    expect(screen.queryByText("Filtre à huile: 10 requested, 6 available")).toBeNull();
  });

  it("never calls a transfer that left short plainly complete", async () => {
    show(transferInTransit({ status: "COMPLETE", inTransitUnits: 0, dispatchedUnits: 10 }));
    expect(await screen.findByText("Complete, 10 of 14 sent")).toBeTruthy();
    expect(screen.queryByText("Complete")).toBeNull();
    cleanup();
    show(transferInTransit({ status: "COMPLETE", inTransitUnits: 0 }));
    expect(await screen.findByText("Complete")).toBeTruthy();
  });

  it("tells the requester that someone else decides", async () => {
    show(transferOrder(), { principalId: transferOrder().requester.principalId! });
    expect(await screen.findByText(/You asked for this transfer/)).toBeTruthy();
    expect(button("Approve")).toBeNull();
    expect(button("Cancel transfer")).toBeTruthy();
  });

  it("tells the dispatcher that someone else confirms", async () => {
    const transfer = transferInTransit();
    show(transfer, { principalId: transfer.dispatch!.by.principalId! });
    expect(await screen.findByText(/Someone else confirms the arrival in Yaoundé/)).toBeTruthy();
    expect(button("Confirm arrival")).toBeNull();
    expect(button("Settle missing units")).toBeNull();
  });

  it("offers the destination the arrival, and nothing of the source branch", async () => {
    const transfer = transferInTransit();
    show(transfer, { role: "TECHNICIAN", branchScope: [transfer.destination.branch.id] });
    expect(await screen.findByText("In transit to Yaoundé: 2 items.")).toBeTruthy();
    expect(button("Confirm arrival")).toBeTruthy();
    expect(button("Settle missing units")).toBeNull();
  });

  it("lists what happened, newest first", async () => {
    search.tab = "history";
    show(transferInTransit());
    await screen.findByText("Dispatched by Awa Ngono");
    const lines = [...document.querySelectorAll("[data-slot=transfer-history] > li")].map((line) => line.textContent);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("Dispatched by Awa Ngono");
    expect(lines[0]).toContain("Filtre à huile: 10");
    expect(lines[1]).toContain("Requested by Hervé Nkoulou");
  });
});
