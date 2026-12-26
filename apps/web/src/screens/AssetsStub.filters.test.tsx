// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { AssetsStub } from "./AssetsStub.js";
import { applyNavigate, resetSearch, useTestSearch } from "../test-router.js";

// A real Link needs a router around it; the screen renders bare here.
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => applyNavigate,
  useSearch: () => useTestSearch(),
  Link: ({
    to,
    params,
    children,
    ...props
  }: {
    to: string;
    params?: Record<string, string>;
    children?: ReactNode;
  }) => (
    <a
      href={Object.entries(params ?? {}).reduce(
        (path, [key, value]) => path.replace(`$${key}`, value),
        to,
      )}
      {...props}
    >
      {children}
    </a>
  ),
}));

function item(assetCode: string, manufacturer: string) {
  return {
    id: `id-${assetCode}`,
    assetCode,
    registrationNumber: null,
    manufacturer,
    model: "Actros",
    lifecycleStatus: "IN_SERVICE",
    grounded: false,
    rowVersion: 1,
    category: { code: "TRUCK", labelFr: "Camion", labelEn: "Truck" },
    branch: { code: "DLA", name: "Douala" },
  };
}

const SUMMARY = { total: 6, inService: 4, attention: 2 };

const REFERENCE = {
  assetClasses: [{ code: "BUS", labelFr: "Autobus", labelEn: "Bus" }],
  branches: [{ id: "branch-yde", code: "YDE", name: "Yaoundé" }],
};

/**
 * Records the `/v1/assets` URLs the screen asks for, one canned body per call.
 * The summary and reference reads answer from their own fixtures — `/v1/assets`
 * is a prefix of `/v1/assets/summary`, so they are matched first.
 */
function stubFetch(bodies: unknown[]) {
  const requested: string[] = [];
  const summaryRequested: string[] = [];
  let call = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url);
      if (href.startsWith("/v1/assets/summary")) {
        summaryRequested.push(href);
        return new Response(JSON.stringify(SUMMARY), { status: 200 });
      }
      if (href.startsWith("/v1/reference/asset-registration")) {
        return new Response(JSON.stringify(REFERENCE), { status: 200 });
      }
      if (!href.startsWith("/v1/assets")) {
        return new Response("{}", { status: 200 });
      }
      requested.push(href);
      const body = bodies[Math.min(call, bodies.length - 1)];
      call += 1;
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  return { requested, summaryRequested };
}

function renderScreen(
  role: MeContext["role"] = "ADMIN",
  enabledModules: MeContext["enabledModules"] = ["CORE", "ASSETS"],
) {
  const me: MeContext = {
    workspaceId: "ws",
    principalId: "p",
    principalType: "HUMAN",
    membershipId: "m",
    displayName: "Sali Ahmadou",
    workspaceName: "Transports Ngwa",
    role,
    branchScope: "ALL",
    enabledModules,
    enabledPresets: ["TRUCKING", "PASSENGER_TRANSPORT"],
    timezone: "Africa/Douala",
  };
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MeCtx.Provider value={me}>
        <AssetsStub />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
}

function lastQuery(requested: string[]) {
  return new URLSearchParams(requested[requested.length - 1]!.split("?")[1]);
}

describe("assets explorer server-side filtering", () => {
  beforeEach(() => {
    sessionStore.save({
      username: "ada",
      workspaceSlug: "ws-1",
      token: "tok",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    resetSearch();
    sessionStore.logout({ username: "ada", workspaceSlug: "ws-1" });
  });

  it("renders the page the server returned", async () => {
    stubFetch([{ items: [item("AST-001", "Mercedes")], nextCursor: null }]);

    renderScreen();

    expect(await screen.findByText("AST-001")).toBeDefined();
  });

  it("sends the search box to the server instead of filtering locally", async () => {
    const { requested } = stubFetch([
      { items: [item("AST-001", "Mercedes")], nextCursor: null },
    ]);
    renderScreen();
    await screen.findByText("AST-001");

    await userEvent.type(
      screen.getByRole("searchbox", { name: /code, plaque/i }),
      "scania",
    );

    await waitFor(() => expect(lastQuery(requested).get("search")).toBe("scania"));
  });

  it("asks the server for the Attention tile's set, not three lifecycle statuses", async () => {
    const { requested } = stubFetch([
      { items: [item("AST-001", "Mercedes")], nextCursor: null },
    ]);
    renderScreen();
    await screen.findByText("AST-001");

    await userEvent.click(screen.getByRole("combobox", { name: "Statut" }));
    await userEvent.click(await screen.findByRole("option", { name: "À surveiller" }));

    await waitFor(() => expect(lastQuery(requested).get("attention")).toBe("true"));
    expect(lastQuery(requested).getAll("status")).toEqual([]);
  });

  it("narrows by class on the server", async () => {
    const { requested } = stubFetch([
      { items: [item("AST-001", "Mercedes")], nextCursor: null },
    ]);
    renderScreen();
    await screen.findByText("AST-001");

    await userEvent.click(screen.getByRole("button", { name: "Filtres" }));
    await userEvent.click(await screen.findByRole("combobox", { name: "Type" }));
    await userEvent.click(await screen.findByRole("option", { name: "Autobus" }));
    await waitFor(() => expect(lastQuery(requested).get("category")).toBe("BUS"));

    // Branch is not one of them: it comes from the shell's switcher, through
    // the branch-scoped read (see AssetsStub.branch.test.tsx).
    expect(screen.queryByRole("combobox", { name: "Agence" })).toBeNull();
  });

  it("sorts through the server, since the cursor is keyed on the order", async () => {
    const { requested } = stubFetch([
      { items: [item("AST-001", "Mercedes")], nextCursor: null },
    ]);
    renderScreen();
    await screen.findByText("AST-001");

    // The default is the read's own: asset code ascending.
    expect(lastQuery(requested).get("sort")).toBe("assetCode:asc");

    await userEvent.click(screen.getByRole("button", { name: /actif/i }));

    await waitFor(() =>
      expect(lastQuery(requested).get("sort")).toBe("assetCode:desc"),
    );
  });

  it("pages with the cursor and steps onto the page it fetched", async () => {
    const { requested } = stubFetch([
      { items: [item("AST-001", "Mercedes")], nextCursor: "page-2" },
      { items: [item("AST-002", "Scania")], nextCursor: null },
    ]);
    renderScreen();
    await screen.findByText("AST-001");

    await userEvent.click(
      screen.getByRole("button", { name: /page suivante/i }),
    );

    expect(await screen.findByText("AST-002")).toBeDefined();
    expect(lastQuery(requested).get("cursor")).toBe("page-2");
  });

  it("offers a way back when a narrowed list comes back empty", async () => {
    const { requested } = stubFetch([
      { items: [item("AST-001", "Mercedes")], nextCursor: null },
      { items: [], nextCursor: null },
    ]);
    renderScreen();
    await screen.findByText("AST-001");

    await userEvent.type(
      screen.getByRole("searchbox", { name: /code, plaque/i }),
      "zzz",
    );

    await waitFor(() => expect(lastQuery(requested).get("search")).toBe("zzz"));
    expect(await screen.findByText(/aucun actif trouvé/i)).toBeDefined();
    expect(
      screen.getByRole("button", { name: /effacer les filtres/i }),
    ).toBeDefined();
  });

  describe("the Overview's filters (#665)", () => {
    it("starts with its search and filters: the tiles moved to the Overview", async () => {
      const { summaryRequested } = stubFetch([{ items: [item("AST-001", "Mercedes")], nextCursor: null }]);
      renderScreen();
      await screen.findByText("AST-001");
      expect(document.querySelector("[data-slot=metric-strip]")).toBeNull();
      expect(summaryRequested).toHaveLength(0);
    });

    it("hands the availability a tile put in the address to the read", async () => {
      resetSearch({ availability: "GROUNDED" });
      const { requested } = stubFetch([{ items: [item("AST-001", "Mercedes")], nextCursor: null }]);
      renderScreen("ADMIN", ["CORE", "ASSETS", "MAINTENANCE"]);
      await screen.findByText("AST-001");
      await waitFor(() => expect(lastQuery(requested).get("availability")).toBe("GROUNDED"));
    });

    it("offers Grounded only while MAINTENANCE is on, and no-trip only while Trips is on", async () => {
      stubFetch([{ items: [item("AST-001", "Mercedes")], nextCursor: null }]);
      const { unmount } = renderScreen("ADMIN", ["CORE", "ASSETS", "MAINTENANCE", "ACTIVITIES"]);
      await screen.findByText("AST-001");
      await userEvent.click(screen.getByRole("combobox", { name: "Disponibilité" }));
      expect(await screen.findByRole("option", { name: "À l'arrêt" })).toBeDefined();
      expect(screen.getByRole("option", { name: "Sans sortie depuis 5 jours ou plus" })).toBeDefined();
      unmount();

      renderScreen("ADMIN", ["CORE", "ASSETS"]);
      await screen.findByText("AST-001");
      await userEvent.click(screen.getByRole("combobox", { name: "Disponibilité" }));
      expect(await screen.findByRole("option", { name: "Peut rouler" })).toBeDefined();
      expect(screen.queryByRole("option", { name: "À l'arrêt" })).toBeNull();
      expect(screen.queryByRole("option", { name: "Sans sortie depuis 5 jours ou plus" })).toBeNull();
    });
  });

  describe("row actions", () => {
    it("opens the record and the documents screen from the row menu", async () => {
      stubFetch([{ items: [item("AST-001", "Mercedes")], nextCursor: null }]);
      renderScreen();
      await screen.findByText("AST-001");

      await userEvent.click(screen.getByRole("button", { name: "Actions" }));
      const menu = await screen.findByRole("menu");

      expect(within(menu).getByText("Ouvrir la fiche du véhicule")).toBeDefined();
      // DOCUMENTS is off for this workspace, so the row offers no way in.
      expect(within(menu).queryByText("Documents")).toBeNull();
    });

    it("says a truck is off the road even though it is still in service", async () => {
      stubFetch([
        { items: [{ ...item("AST-001", "Mercedes"), grounded: true }, item("AST-002", "Iveco")], nextCursor: null },
      ]);
      renderScreen();

      const row = (await screen.findByText("AST-001")).closest("tr") as HTMLElement;
      expect(within(row).getByText("À l'arrêt")).toBeDefined();
      expect(screen.getAllByText("À l'arrêt")).toHaveLength(1);
    });

    it("says a truck in service that nothing stops can drive", async () => {
      await i18n.changeLanguage("en");
      stubFetch([{ items: [item("CAM-1", "Mercedes")], nextCursor: null }]);
      renderScreen();
      expect(within(await screen.findByRole("row", { name: /CAM-1/ })).getByText("Can drive")).toBeTruthy();
      await i18n.changeLanguage("fr-CM");
    });

    it("offers the asset's commands and opens one as a dialog", async () => {
      stubFetch([
        {
          items: [{ ...item("AST-001", "Mercedes"), lifecycleStatus: "REGISTERED" }],
          nextCursor: null,
        },
      ]);
      renderScreen();
      await screen.findByText("AST-001");

      await userEvent.click(screen.getByRole("button", { name: "Actions" }));
      const menu = await screen.findByRole("menu");
      expect(within(menu).getByText("Mettre en service")).toBeDefined();
      expect(within(menu).getByText("Changer d'agence")).toBeDefined();

      await userEvent.click(within(menu).getByText("Mettre en service"));

      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByRole("button", { name: "Mettre en service" })).toBeDefined();
    });

    it("offers a viewer no commands at all", async () => {
      stubFetch([{ items: [item("AST-001", "Mercedes")], nextCursor: null }]);
      renderScreen("CASHIER");
      await screen.findByText("AST-001");

      await userEvent.click(screen.getByRole("button", { name: "Actions" }));
      const menu = await screen.findByRole("menu");

      expect(within(menu).queryByText("Changer d'agence")).toBeNull();
      expect(within(menu).getByText("Ouvrir la fiche du véhicule")).toBeDefined();
    });
  });
});
