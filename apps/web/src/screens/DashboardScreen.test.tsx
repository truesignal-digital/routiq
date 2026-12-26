// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import type { DashboardResponse, ModuleCode, Role } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { i18n } from "../i18n/index.js";

const session = {
  username: "ada",
  workspaceSlug: "transports-douala",
  token: "token",
  expiresAt: "2099-01-01T00:00:00.000Z",
};

vi.mock("../auth/store.js", () => ({
  sessionStore: { getActive: () => session, getToken: () => "token", logout: vi.fn() },
  useActiveSession: () => session,
}));
vi.mock("../action/ActionList.js", () => ({ ActionList: () => <section data-slot="action-list" /> }));

const { DashboardScreen } = await import("./DashboardScreen.js");

const dashboard: DashboardResponse = {
  assets: {
    total: 12,
    byStatus: { REGISTERED: 2, IN_SERVICE: 9, UNDER_MAINTENANCE: 1, SOLD: 0, RETIRED: 0, WRITTEN_OFF: 0 },
  },
  openPeriod: null,
  pendingApprovals: null,
  series: [],
};

const requested: string[] = [];

function me(role: Role, enabledModules: ModuleCode[]): MeContext {
  return {
    workspaceId: "33333333-3333-4333-8333-333333333333",
    principalId: "44444444-4444-4444-8444-444444444444",
    principalType: "HUMAN",
    membershipId: "55555555-5555-4555-8555-555555555555",
    displayName: "Sali Ahmadou",
    workspaceName: "Transports Ngwa",
    role,
    branchScope: "ALL",
    enabledModules,
    enabledPresets: ["TRUCKING", "PASSENGER_TRANSPORT"],
    timezone: "Africa/Douala",
    companyTheme: "ROUTIQ",
  };
}

/** The real DashboardScreen over stub pages: who gets what under Home. */
function open(membership: MeContext, path = "/") {
  const rootRoute = createRootRoute();
  const home = createRoute({ getParentRoute: () => rootRoute, id: "home", component: DashboardScreen });
  const pages = ["/", "/to-do", "/profit-by-vehicle", "/profit-by-branch", "/dashboards"].map((page) =>
    createRoute({ getParentRoute: () => home, path: page, component: () => <div data-testid="page">{page}</div> }),
  );
  const elsewhere = ["/assets", "/maintenance"].map((other) =>
    createRoute({ getParentRoute: () => rootRoute, path: other, component: () => <div>{other}</div> }),
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren([home.addChildren(pages), ...elsewhere]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeCtx.Provider value={membership}>
        <RouterProvider router={router} />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
  return router;
}

const MONEY: ModuleCode[] = ["CORE", "ASSETS", "FINANCE"];
const PAGES = ["/", "/to-do", "/profit-by-vehicle", "/profit-by-branch", "/dashboards"];

let status = 200;

beforeEach(async () => {
  requested.length = 0;
  status = 200;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return { ok: status < 300, status, json: async () => dashboard } as Response;
    }),
  );
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Home by role (#666)", () => {
  it.each(["DIRECTOR", "ADMIN", "FINANCE"] as const)("opens every page under Home for %s", async (role) => {
    for (const page of PAGES) {
      open(me(role, MONEY), page);
      expect((await screen.findByTestId("page")).textContent).toBe(page);
      cleanup();
    }
  });

  it.each([
    ["CASHIER", ["/", "/to-do"]],
    ["DRIVER", ["/"]],
  ] as const)("gives %s the Money module's page at %s and no other", async (role, own) => {
    for (const page of own) {
      open(me(role, MONEY), page);
      expect((await screen.findByTestId("page")).textContent).toBe(page);
      cleanup();
    }
    for (const page of PAGES.filter((candidate) => !(own as readonly string[]).includes(candidate))) {
      const router = open(me(role, MONEY), page);
      await waitFor(() => expect(router.state.location.pathname).toBe("/"));
      cleanup();
    }
  });

  it("opens a technician on Maintenance", async () => {
    const router = open(me("TECHNICIAN", [...MONEY, "MAINTENANCE"]));
    await waitFor(() => expect(router.state.location.pathname).toBe("/maintenance"));
  });
});

describe("Home without Money", () => {
  it("shows what they can start and the fleet, counted by the server", async () => {
    open(me("DIRECTOR", ["CORE", "ASSETS"]));
    await screen.findByText("of 12 registered assets");
    const tile = document.querySelector("[data-metric='assets']");
    expect(tile?.querySelector("[data-slot='metric-value']")?.textContent).toBe("9");
    expect(tile?.querySelector("[data-slot='metric-link']")?.getAttribute("href")).toBe("/assets");
    expect(document.querySelector("[data-slot='action-list']")).not.toBeNull();
    expect(screen.queryByTestId("page")).toBeNull();
    expect(requested.every((url) => url.startsWith("/v1/dashboard"))).toBe(true);
  });

  it("shows no number when the read fails", async () => {
    status = 500;
    open(me("DIRECTOR", ["CORE", "ASSETS"]));
    await waitFor(() =>
      expect(document.querySelector("[data-metric='assets'] [data-slot='metric-value']")?.textContent).toBe("—"),
    );
  });

  it("says why Home is empty when every module is off, and what the company keeps (#622)", async () => {
    open(me("DIRECTOR", ["CORE"]));
    expect(
      await screen.findByText(
        "Home has nothing to show: the modules that fill it are switched off for your company. The Company pages in the menu still work.",
      ),
    ).toBeTruthy();
  });

  it("points no one at Company pages they do not have (#622)", async () => {
    open(me("DRIVER", ["CORE"]));
    expect(
      await screen.findByText("Home has nothing to show: the modules that fill it are switched off for your company."),
    ).toBeTruthy();
  });
});
