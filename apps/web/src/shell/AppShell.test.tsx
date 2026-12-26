// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import type { ModuleCode } from "@routiq/contracts";
import type { MeContext } from "../auth/me.js";
import { i18n } from "../i18n/index.js";

const me: { current: MeContext | undefined } = { current: undefined };

vi.mock("../auth/me.js", async () => {
  const actual = await vi.importActual<typeof import("../auth/me.js")>("../auth/me.js");
  return { ...actual, useMe: () => ({ data: me.current }) };
});

const session = {
  username: "ada",
  workspaceSlug: "transports-douala",
  token: "token",
  expiresAt: "2099-01-01T00:00:00.000Z",
};
const logout = vi.fn();

/** The active session as the store holds it; a test may end it mid-render. */
const active: { current: typeof session | undefined; listeners: Set<() => void> } = { current: session, listeners: new Set() };

vi.mock("../auth/store.js", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    sessionStore: { logout, getActive: () => active.current, getToken: () => "token" },
    useActiveSession: () =>
      useSyncExternalStore(
        (onChange) => {
          active.listeners.add(onChange);
          return () => active.listeners.delete(onChange);
        },
        () => active.current,
      ),
  };
});

/** The shell's branch switcher reads its options from here; no Query client. */
const branches: { current: Array<{ id: string; code: string; name: string }> } = {
  current: [],
};

vi.mock("../reference/asset-registration.js", () => ({
  useAssetRegistrationReference: () => ({
    data: { assetClasses: [], branches: branches.current },
    isError: false,
    refetch: vi.fn(),
  }),
}));

/** The notice's own behaviour has its own test; here only where it sits. */
/** The real notice only where a test reads the approval chain through it (#496). */
const realNotice = { current: false };
vi.mock("../approval-rules/ApprovalRulesNotice.js", async () => {
  const actual = await vi.importActual<typeof import("../approval-rules/ApprovalRulesNotice.js")>(
    "../approval-rules/ApprovalRulesNotice.js",
  );
  return {
    ApprovalRulesNotice: () =>
      realNotice.current ? <actual.ApprovalRulesNotice /> : <div data-testid="rules-notice" />,
  };
});

const { AppShell } = await import("./AppShell.js");
const { clearSessionEndedNotice, endSessionIfSignedOut } = await import("../auth/sign-out.js");
const { PageContainer } = await import("../components/page-container.js");

function membership(enabledModules: ModuleCode[]): MeContext {
  return {
    workspaceId: "11111111-1111-4111-8111-111111111111",
    principalId: "22222222-2222-4222-8222-222222222222",
    principalType: "HUMAN",
    membershipId: "33333333-3333-4333-8333-333333333333",
    displayName: "Sali Ahmadou",
    workspaceName: "Transports Ngwa",
    role: "ADMIN",
    branchScope: "ALL",
    enabledModules,
    enabledPresets: ["TRUCKING", "PASSENGER_TRANSPORT"],
    timezone: "Africa/Douala",
  };
}

/** jsdom evaluates no media queries, so `useIsMobile` is driven explicitly. */
function setViewport(width: number) {
  window.innerWidth = width;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: width < 768,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

const SCREEN_PATHS = [
  "/",
  "/assets",
  "/assets/new",
  "/finance/entries",
  "/finance/periods",
  "/maintenance",
] as const;

let client = new QueryClient();

async function renderShell(initialPath: string, ready = () => screen.findByTestId("screen")) {
  const rootRoute = createRootRoute();
  const shellRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "app",
    component: AppShell,
  });
  const loginRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/login",
    component: () => <div>login screen</div>,
  });
  const screenRoutes = SCREEN_PATHS.map((path) =>
    createRoute({
      getParentRoute: () => shellRoute,
      path,
      component: () => <div data-testid="screen">{path}</div>,
    }),
  );
  const pageRoute = createRoute({
    getParentRoute: () => shellRoute,
    path: "/framed-page",
    component: () => (
      <PageContainer>
        <h1 data-testid="screen">Framed page</h1>
        {/* A tab's permission screen is a container inside the page. */}
        <PageContainer>inner</PageContainer>
      </PageContainer>
    ),
  });
  const routeTree = rootRoute.addChildren([
    loginRoute,
    shellRoute.addChildren([...screenRoutes, pageRoute]),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });

  client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    </QueryClientProvider>,
  );
  await ready();
  return router;
}

/** Nav links live in the sidebar; the brand link and logout are not sections. */
function navLinkNames(): string[] {
  return within(screen.getByRole("navigation", { name: "Navigation" }))
    .getAllByRole("link")
    .map((link) => link.textContent?.trim() ?? "");
}

function activeNavName(): string | undefined {
  return within(screen.getByRole("navigation", { name: "Navigation" }))
    .getAllByRole("link")
    .find((link) => link.hasAttribute("data-active"))
    ?.textContent?.trim();
}

beforeEach(async () => {
  logout.mockClear();
  active.current = session;
  localStorage.clear();
  me.current = membership(["CORE", "ASSETS", "FINANCE"]);
  branches.current = [{ id: "branch-dla", code: "DLA", name: "Douala" }];
  setViewport(1280);
  await i18n.changeLanguage("en");
});

afterEach(cleanup);

describe("AppShell when the session ends while it is open", () => {
  beforeEach(() => {
    logout.mockImplementation(() => {
      active.current = undefined;
      for (const notify of active.listeners) notify();
    });
  });

  afterEach(() => {
    logout.mockReset();
    clearSessionEndedNotice();
    active.current = session;
  });

  it("goes back to sign-in after a 401, keeping the page to return to, instead of waiting on skeletons", async () => {
    const router = await renderShell("/finance/entries");
    act(() => endSessionIfSignedOut(client, "AUTH_INVALID_TOKEN"));
    expect(await screen.findByText("login screen")).toBeTruthy();
    expect(screen.queryByTestId("screen")).toBeNull();
    expect(router.state.location.search).toEqual({ redirect: "/finance/entries" });
  });

  it("lands a deliberate sign-out on sign-in with no page to return to", async () => {
    const router = await renderShell("/finance/entries");
    await userEvent.click(screen.getByRole("button", { name: /^Sali Ahmadou/ }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    expect(await screen.findByText("login screen")).toBeTruthy();
    await waitFor(() => expect(router.state.location.search).toEqual({}));
  });
});

describe("AppShell offline notice (#576)", () => {
  afterEach(() => vi.restoreAllMocks());

  function setOnline(online: boolean) {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
    act(() => {
      window.dispatchEvent(new Event(online ? "online" : "offline"));
    });
  }

  const notice = "You're offline. Pages will load when the connection is back.";

  it("says the app is offline under the site header while the connection is down", async () => {
    await renderShell("/assets");
    expect(screen.queryByText(notice)).toBeNull();

    setOnline(false);
    const shown = screen.getByText(notice);
    const header = document.querySelector("[data-slot='sidebar-inset'] header");
    expect(header?.compareDocumentPosition(shown) ?? 0).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(shown.closest("[role='status']")).not.toBeNull();

    setOnline(true);
    expect(screen.queryByText(notice)).toBeNull();
  });
});

describe("AppShell (sidebar frame)", () => {
  it("renders every screen inside the sidebar inset, under the site header", async () => {
    await renderShell("/assets");

    const inset = document.querySelector("[data-slot='sidebar-inset']");
    expect(inset).not.toBeNull();
    expect(inset?.contains(screen.getByTestId("screen"))).toBe(true);
    expect(inset?.querySelector("header")).not.toBeNull();
  });

  it("lets the inset shrink below its content, so a wide table scrolls in its card instead of widening the page (#450)", async () => {
    await renderShell("/assets");

    // The inset is a flex item beside the sidebar; at the default
    // `min-width: auto` it grows to the widest table's min-content width.
    const inset = document.querySelector("[data-slot='sidebar-inset']");
    expect(inset?.classList.contains("min-w-0")).toBe(true);
  });

  it("pins the bottom bar for phones only (#318)", async () => {
    await renderShell("/assets");

    const navs = screen.getAllByRole("navigation");
    expect(navs.map((nav) => nav.getAttribute("aria-label")).sort()).toEqual([
      "Breadcrumb",
      "Navigation",
      "Shortcuts",
    ]);
    const bar = screen.getByRole("navigation", { name: "Shortcuts" });
    expect(bar.classList.contains("md:hidden")).toBe(true);
  });

  it("shows one nav item per enabled module", async () => {
    await renderShell("/assets");
    expect(navLinkNames()).toEqual(["Dashboard", "Assets", "Money", "Forms", "Suppliers", "People", "Company settings"]);
  });

  it("groups the rows under Daily work and Company", async () => {
    await renderShell("/assets");
    const nav = screen.getByRole("navigation", { name: "Navigation" });
    const headings = [...nav.querySelectorAll("[data-sidebar='group-label']")].map((h) => h.textContent);
    expect(headings).toEqual(["Daily work", "Company"]);
  });

  it("drops the section of a disabled module entirely", async () => {
    me.current = membership(["CORE", "ASSETS"]);
    await renderShell("/assets");
    // Forms stays: Vehicles prints its QR codes there.
    expect(navLinkNames()).toEqual(["Dashboard", "Assets", "Forms", "Suppliers", "People", "Company settings"]);
  });

  it("renders only module-less sections while membership is still loading", async () => {
    me.current = undefined;
    // A core page: a module's page waits for membership (ModulePageGate).
    await renderShell("/");
    expect(navLinkNames()).toEqual(["Dashboard"]);
  });

  it("marks the section owning the route active, and only that one", async () => {
    await renderShell("/finance/periods");
    expect(activeNavName()).toBe("Money");
  });

  it("highlights Home on the landing route without swallowing the others", async () => {
    await renderShell("/");
    expect(activeNavName()).toBe("Dashboard");

    cleanup();
    await renderShell("/assets/new");
    expect(activeNavName()).toBe("Assets");
  });

  it("keeps the parent section active on a child route", async () => {
    await renderShell("/assets/new");
    expect(activeNavName()).toBe("Assets");
  });

  it("names the current section in the site header", async () => {
    await renderShell("/finance/entries");
    const header = document.querySelector("[data-slot='sidebar-inset'] header");
    expect(header?.textContent).toContain("Money");
  });

  it("names a switched-off module's page in the site header, not just Home (#617)", async () => {
    await renderShell("/maintenance", () => screen.findByText("This module is not enabled for your company."));
    const header = document.querySelector("[data-slot='sidebar-inset'] header");
    expect(header?.querySelector("[data-slot='breadcrumb-page']")?.textContent).toBe("Maintenance");
    expect(screen.queryByTestId("screen")).toBeNull();
  });

  it("overrides the English labels the vendored trigger and rail ship with", async () => {
    await renderShell("/assets");

    // aria-label wins over each one's own hardcoded "Toggle Sidebar".
    for (const slot of ["sidebar-trigger", "sidebar-rail"]) {
      const control = document.querySelector(`[data-slot='${slot}']`);
      expect(control?.getAttribute("aria-label")).toBe("Show or hide the menu");
    }
    const rail = document.querySelector("[data-slot='sidebar-rail']");
    expect(rail?.getAttribute("title")).toBe("Show or hide the menu");
  });

  it("puts the branch switcher in the site header when the scope spans branches", async () => {
    branches.current = [
      { id: "branch-dla", code: "DLA", name: "Douala" },
      { id: "branch-yde", code: "YDE", name: "Yaoundé" },
    ];
    await renderShell("/assets");

    const header = document.querySelector("[data-slot='sidebar-inset'] header");
    const switcher = screen.getByRole("combobox", { name: "Current branch" });
    expect(header?.contains(switcher)).toBe(true);
    expect(switcher.textContent).toContain("All my branches");
  });

  it("names the sole branch of a single-branch member without offering a choice", async () => {
    await renderShell("/assets");

    expect(screen.queryByRole("combobox", { name: "Current branch" })).toBeNull();
    // Still on screen: the scope is in force either way, and the shell is where
    // that is said.
    expect(screen.getByLabelText("Current branch").textContent).toBe("Douala");
  });

  it("marks the shell while a single branch is in force, and drops it on all", async () => {
    branches.current = [
      { id: "branch-dla", code: "DLA", name: "Douala" },
      { id: "branch-yde", code: "YDE", name: "Yaoundé" },
    ];
    await renderShell("/assets");
    const header = document.querySelector("[data-slot='sidebar-inset'] header");

    expect(header?.getAttribute("data-branch-scoped")).toBeNull();

    await userEvent.click(screen.getByRole("combobox", { name: "Current branch" }));
    await userEvent.click(await screen.findByRole("option", { name: "Douala" }));

    // One accent for "scoped", whichever branch it is — never a per-branch colour.
    expect(header?.getAttribute("data-branch-scoped")).toBe("true");
  });

  it("announces a branch switch to screen readers", async () => {
    branches.current = [
      { id: "branch-dla", code: "DLA", name: "Douala" },
      { id: "branch-yde", code: "YDE", name: "Yaoundé" },
    ];
    await renderShell("/assets");

    await userEvent.click(screen.getByRole("combobox", { name: "Current branch" }));
    await userEvent.click(await screen.findByRole("option", { name: "Yaoundé" }));

    const live = document.querySelector("[aria-live='polite']");
    expect(live?.textContent).toBe("You are viewing: Yaoundé");
  });

  it("shows the approval-rules notice another member's change raised, on the next screen once a minute has passed (#422, #496)", async () => {
    const { APPROVAL_CHAIN_RECHECK_MS } = await import("../approval-rules/useApprovalChain.js");
    let notice: { changeId: string; changedAt: string; changedBy: string } | null = null;
    const chainReads = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (new URL(String(input), "http://app.test").pathname !== "/v1/approval-chain") return new Response(null, { status: 404 });
        chainReads();
        return Response.json({ currency: "XAF", chains: [], notice });
      }),
    );
    realNotice.current = true;
    try {
      // The notice sits in the page's own column (#467), so only a page container shows it.
      const router = await renderShell("/framed-page");
      await waitFor(() => expect(chainReads).toHaveBeenCalledTimes(1));

      // Direction changes the rules; within the minute, moving screens asks nothing.
      notice = { changeId: "change-1", changedAt: "2026-10-05T09:00:00.000Z", changedBy: "Mme Ngo" };
      await router.navigate({ to: "/finance/entries" });
      await screen.findByText("/finance/entries");
      await router.navigate({ href: "/framed-page" });
      await screen.findByText("Framed page");
      expect(chainReads).toHaveBeenCalledTimes(1);
      expect(document.querySelector("[data-slot='approval-rules-notice']")).toBeNull();

      // A minute later, the next screen asks again and the notice appears.
      const key = ["ws", session.workspaceSlug, "approval-chain"];
      client.setQueryData(key, client.getQueryData(key), { updatedAt: Date.now() - APPROVAL_CHAIN_RECHECK_MS });
      await router.navigate({ to: "/assets" });
      await screen.findByText("/assets");
      await router.navigate({ href: "/framed-page" });
      await waitFor(() => expect(document.querySelector("[data-slot='approval-rules-notice']")).not.toBeNull());
      expect(chainReads).toHaveBeenCalledTimes(2);
    } finally {
      realNotice.current = false;
      vi.unstubAllGlobals();
    }
  });

  it("puts the approval-rules notice in the page's own column, once (#467)", async () => {
    await renderShell("/framed-page");

    const notices = screen.getAllByTestId("rules-notice");
    expect(notices).toHaveLength(1);
    const column = screen.getByTestId("screen").closest("section");
    expect(column?.hasAttribute("data-page-frame")).toBe(true);
    expect(notices[0]?.parentElement).toBe(column);
  });

  it("logs out from the sidebar footer, forgetting every read made under the session", async () => {
    await renderShell("/assets");
    client.setQueryData(["ws", session.workspaceSlug, "me"], me.current);
    // As the real store does: the bell stops asking once there is no session.
    logout.mockImplementationOnce(() => {
      active.current = undefined;
      for (const listener of active.listeners) listener();
    });
    await userEvent.click(screen.getByRole("button", { name: /^Sali Ahmadou/ }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    expect(logout).toHaveBeenCalledWith(session);
    expect(client.getQueryCache().getAll()).toEqual([]);
    expect(await screen.findByText("login screen")).toBeTruthy();
  });

  describe("preset vocabulary", () => {
    it("renames the chrome of a single-preset workspace", async () => {
      me.current = { ...membership(["CORE", "ASSETS", "FINANCE"]), enabledPresets: ["TRUCKING"] };
      await renderShell("/assets");
      expect(navLinkNames()).toEqual(["Dashboard", "Trucks", "Money", "Forms", "Suppliers", "People", "Company settings"]);
    });

    // Runs after the overlay above: also proves unmounting clears it.
    it("keeps the base vocabulary for a mixed fleet", async () => {
      await renderShell("/assets");
      expect(navLinkNames()).toEqual(["Dashboard", "Assets", "Money", "Forms", "Suppliers", "People", "Company settings"]);
    });
  });

  describe("mobile", () => {
    beforeEach(() => setViewport(390));

    it("opens the sidebar sheet from the bottom bar's Menu, which steps aside meanwhile (#318)", async () => {
      await renderShell("/assets");

      const bar = screen.getByRole("navigation", { name: "Shortcuts" });
      await userEvent.click(within(bar).getByRole("button", { name: "Menu" }));

      expect(await screen.findByRole("dialog", { name: "Navigation menu" })).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("navigation", { name: "Shortcuts" })).toBeNull());
    });

    it("keeps the nav behind the bar's Menu until it is opened", async () => {
      await renderShell("/assets");

      expect(screen.queryByRole("navigation", { name: "Navigation" })).toBeNull();

      await userEvent.click(screen.getByRole("button", { name: "Menu" }));

      expect(navLinkNames()).toEqual(["Dashboard", "Assets", "Money", "Forms", "Suppliers", "People", "Company settings"]);
    });

    it("closes the sheet after navigating", async () => {
      const router = await renderShell("/assets");

      await userEvent.click(screen.getByRole("button", { name: "Menu" }));
      await userEvent.click(screen.getByRole("link", { name: "Money" }));

      expect(router.state.location.pathname).toBe("/finance");
      expect(screen.queryByRole("navigation", { name: "Navigation" })).toBeNull();
    });

    it("labels the sheet in the active language", async () => {
      await renderShell("/assets");
      await userEvent.click(screen.getByRole("button", { name: "Menu" }));
      expect(screen.getByRole("dialog", { name: "Navigation menu" })).toBeTruthy();

      cleanup();
      await i18n.changeLanguage("fr-CM");
      await renderShell("/assets");
      await userEvent.click(
        screen.getByRole("button", { name: "Menu" }),
      );
      expect(screen.getByRole("dialog", { name: "Menu de navigation" })).toBeTruthy();
    });

    it("gives nav items and the bar's Menu a 44px touch target", async () => {
      await renderShell("/assets");

      const trigger = screen.getByRole("button", { name: "Menu" });
      expect(trigger.className).toContain("h-16");

      await userEvent.click(trigger);
      for (const link of within(
        screen.getByRole("navigation", { name: "Navigation" }),
      ).getAllByRole("link")) {
        expect(link.className).toContain("min-h-11");
      }
    });
  });
});
