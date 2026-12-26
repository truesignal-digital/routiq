// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PurchaseOrderDetail } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { purchaseOrder } from "../test/purchase-order.js";
import { PurchaseOrderDetailScreen } from "./PurchaseOrderDetailScreen.js";

const navigate = vi.hoisted(() => vi.fn());
const search = vi.hoisted(() => ({ tab: undefined, open: undefined as string | undefined }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => navigate,
  useParams: () => ({ orderId: "55555555-5555-4555-8555-555555555555" }),
  useSearch: ({ select }: { select: (value: typeof search) => unknown }) => select(search),
}));
vi.mock("../shell/record-crumb.js", () => ({ useRecordCrumb: () => undefined }));

const identity = { username: "order-test", workspaceSlug: "order-test" };
const me = {
  workspaceId: "11111111-1111-4111-8111-111111111119",
  principalId: "someone-else",
  principalType: "HUMAN",
  membershipId: "33333333-3333-4333-8333-333333333333",
  role: "ADMIN",
  branchScope: "ALL",
  enabledModules: ["CORE", "INVENTORY", "PURCHASING"],
  enabledPresets: ["TRUCKING"],
  timezone: "Africa/Douala",
  displayName: "Paul Mbarga",
  workspaceName: "Sotrafret",
} as MeContext;

function show(order: PurchaseOrderDetail) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) =>
      String(input).startsWith(`/v1/purchase-orders/${order.id}`)
        ? new Response(JSON.stringify(order), { status: 200 })
        : new Response("{}", { status: 503 }),
    ),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeCtx.Provider value={me}>
        <PurchaseOrderDetailScreen />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
}

const approved = purchaseOrder({ status: "APPROVED", delivery: "AWAITING" });

describe("an order opened to receive it", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  beforeEach(() => sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" }));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    navigate.mockClear();
    sessionStore.logout(identity);
    search.open = undefined;
  });

  it("starts on the delivery form, and drops it from the address once closed", async () => {
    search.open = "receive";
    show(approved);
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    expect(navigate.mock.lastCall?.[0].search({ open: "receive" })).toEqual({ open: undefined });
  });

  it("waits for the button when the address asks for nothing", async () => {
    show(approved);
    expect(await screen.findByRole("button", { name: "Receive a delivery" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the order alone when it can't be received", async () => {
    search.open = "receive";
    show(purchaseOrder());
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("dates an order made just after midnight in Douala on that day", async () => {
    vi.stubEnv("TZ", "Africa/Douala");
    show({ ...approved, createdAt: "2026-07-21T23:20:00.000Z" });
    expect(await screen.findByText(/22 Jul 2026/)).toBeTruthy();
    vi.unstubAllEnvs();
  });
});
