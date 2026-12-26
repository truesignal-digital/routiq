// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../i18n/index.js";
import { MeCtx, type MeContext } from "../auth/me.js";
import { TrucksFrame } from "../assets/TrucksFrame.js";
import { AssetsStub } from "./AssetsStub.js";
import { applyNavigate, useTestSearch } from "../test-router.js";

// A real Link needs a router around it; the screen renders bare here.
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => applyNavigate,
  useSearch: () => useTestSearch(),
  useRouterState: ({ select }: { select: (state: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: "/assets/list" } }),
  // The Trucks page frame draws the list tab here.
  Outlet: () => <AssetsStub />,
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

/** The Trucks page as the router draws it: the frame (header, tabs) around the list tab. */
function renderWith(
  role: MeContext["role"],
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
    <QueryClientProvider client={new QueryClient()}>
      <MeCtx.Provider value={me}>
        <TrucksFrame />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe("register affordances by role", () => {
  it("ADMIN sees the register affordance", () => {
    renderWith("ADMIN");
    expect(
      screen.getAllByRole("link", { name: /enregistrer un actif/i }).length,
    ).toBeGreaterThan(0);
  });

  it("CASHIER sees zero mutating affordances", () => {
    renderWith("CASHIER");
    expect(screen.queryByRole("link", { name: /enregistrer un actif/i })).toBeNull();
    expect(document.querySelector('a[href="/assets/new"]')).toBeNull();
    expect(document.querySelector('a[href="/assets/import"]')).toBeNull();
  });

  it("offers one button in the page header, and Import in the list's own menu", async () => {
    renderWith("ADMIN");
    expect(document.querySelectorAll('a[href="/assets/new"]')).toHaveLength(1);
    await userEvent.click(document.querySelector("[data-slot='list-actions']")!);
    expect(await screen.findByRole("menuitem", { name: "Importer" })).toBeDefined();
  });

  it("keeps Import out of the list's menu for a role that may not register a truck", async () => {
    renderWith("CASHIER");
    await userEvent.click(document.querySelector("[data-slot='list-actions']")!);
    expect(await screen.findByRole("menuitem", { name: "Exporter vers Excel" })).toBeDefined();
    expect(await screen.findByRole("menuitem", { name: "Imprimer les codes QR" })).toBeDefined();
    expect(screen.queryByRole("menuitem", { name: "Importer" })).toBeNull();
    // The column choice sits in the same menu.
    expect(screen.getAllByRole("menuitemcheckbox").length).toBeGreaterThan(0);
  });
});

describe("module gating", () => {
  // With Assets off the shell never opens this screen: modules/manifests.test.tsx.
  it("serves the fleet to a role that may not register one", () => {
    renderWith("CASHIER");

    expect(screen.getByRole("searchbox")).toBeDefined();
  });
});
