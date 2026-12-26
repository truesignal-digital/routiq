// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MeCtx, type MeContext } from "../auth/me.js";
import { i18n } from "../i18n/index.js";
import { me } from "../vehicle/test/fixtures.js";
import { PurchaseOrderDetailScreen } from "./PurchaseOrderDetailScreen.js";
import { StockScreen } from "./StockScreen.js";

const at = vi.hoisted(() => ({ route: "/app/stock/orders", navigate: vi.fn() }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  Link: ({ children, to }: { children?: ReactNode; to: string }) => <a href={to}>{children}</a>,
  Outlet: () => null,
  useMatches: () => at.route,
  useNavigate: () => at.navigate,
  useSearch: () => ({}),
  useParams: () => ({ orderId: "66666666-6666-4666-8666-666666666666" }),
}));

const stock: MeContext = me("DIRECTOR", ["CORE", "FINANCE", "INVENTORY", "PURCHASING"]);

function show(screenShown: ReactNode, viewer: MeContext) {
  const fetched = vi.fn(async () => new Response("{}", { status: 503 }));
  vi.stubGlobal("fetch", fetched);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeCtx.Provider value={viewer}>{screenShown}</MeCtx.Provider>
    </QueryClientProvider>,
  );
  return fetched;
}

describe("Stock's order tabs", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("offers Purchase orders and Transfer orders to a company with several branches", () => {
    show(<StockScreen />, stock);
    expect(screen.getByRole("link", { name: "Purchase orders" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Transfer orders" })).toBeTruthy();
  });

  it("hides Transfer orders while the company has one branch", () => {
    show(<StockScreen />, { ...stock, oneBranch: true });
    expect(screen.getByRole("link", { name: "Purchase orders" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Transfer orders" })).toBeNull();
  });

  it("keeps Transfer orders for a member of one branch in a company with several", () => {
    show(<StockScreen />, { ...stock, role: "TECHNICIAN", branchScope: ["00000000-0000-4000-8000-0000000000b1"] });
    expect(screen.getByRole("link", { name: "Transfer orders" })).toBeTruthy();
  });

  it.each(["CASHIER", "DRIVER"] as const)("tells a %s who typed the address that the role does not allow it, and asks the server nothing", (role) => {
    const fetched = show(<StockScreen />, { ...stock, role });
    expect(screen.getByText("Your role does not allow this action.")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
  });

  it("asks the server for no order while Purchasing is off", () => {
    const fetched = show(<PurchaseOrderDetailScreen />, { ...stock, enabledModules: ["CORE", "FINANCE", "INVENTORY"] });
    expect(fetched).not.toHaveBeenCalled();
    expect(screen.getByText("Purchase orders")).toBeTruthy();
  });
});

describe("Stock's item list", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    at.route = "/app/stock/orders";
  });

  it("offers the import to Direction before any item is listed", async () => {
    at.route = "/app/stock/parts";
    show(<StockScreen />, stock);
    await userEvent.click(await screen.findByRole("button", { name: "More options" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Import" }));
    expect(at.navigate).toHaveBeenCalledWith({ to: "/more/import", search: { kind: "STOCK" } });
  });

  it("does not offer it to Finance", async () => {
    at.route = "/app/stock/parts";
    show(<StockScreen />, { ...stock, role: "FINANCE" });
    expect(await screen.findByText(i18n.t("stock.parts.loading"))).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "More options" }));
    expect(await screen.findByRole("menu")).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Import" })).toBeNull();
  });
});
