// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ModuleCode, Role } from "@routiq/contracts";
import { i18n } from "../i18n/index.js";

const me = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("../auth/me.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth/me.js")>()),
  useMeContext: () => me.value,
}));
vi.mock("../settings/ApprovalSettings.js", () => ({ ApprovalSettings: () => <section aria-label="approvals" /> }));
vi.mock("../settings/CompanySection.js", () => ({ CompanySection: () => <section aria-label="company" /> }));
vi.mock("../settings/CategoriesSection.js", () => ({
  CategoriesSection: ({ creating }: { creating: boolean }) => (
    <section aria-label="categories">{creating && <div role="dialog" aria-label="create-category" />}</section>
  ),
}));
vi.mock("./BranchesScreen.js", () => ({ BranchesScreen: () => <section aria-label="branches" /> }));
vi.mock("../branches/CreateBranchDialog.js", () => ({
  CreateBranchDialog: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="create-branch" /> : null,
}));

const { CompanySettingsScreen } = await import("./CompanySettingsScreen.js");

async function as(role: Role, { modules = ["CORE", "FINANCE"], tab }: { modules?: ModuleCode[]; tab?: string } = {}) {
  me.value = { role, enabledModules: modules };
  const root = createRootRoute();
  const page = createRoute({
    getParentRoute: () => root,
    path: "/more/company",
    validateSearch: (search: Record<string, unknown>) => search,
    component: CompanySettingsScreen,
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: [`/more/company${tab === undefined ? "" : `?tab=${tab}`}`] }),
  });
  render(<RouterProvider router={router} />);
  await vi.waitFor(() => expect(router.state.status).toBe("idle"));
}

const tabNames = () => screen.getAllByRole("tab").map((tab) => tab.textContent);

beforeAll(async () => {
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});
afterEach(cleanup);

describe("CompanySettingsScreen (#889, #708, #895)", () => {
  it("opens on the company for the Director, with every tab", async () => {
    await as("DIRECTOR");
    expect(await screen.findByRole("heading", { name: "Company settings" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "company" })).toBeTruthy();
    expect(tabNames()).toEqual(["Company", "Branches", "Categories", "Approvals"]);
  });

  it("offers an Administrator every tab but Branches", async () => {
    await as("ADMIN");
    await screen.findByRole("region", { name: "company" });
    expect(tabNames()).toEqual(["Company", "Categories", "Approvals"]);
  });

  it("stays complete with every module off; only the approvals go (#708)", async () => {
    await as("DIRECTOR", { modules: ["CORE"], tab: "approvals" });
    expect(await screen.findByRole("region", { name: "company" })).toBeTruthy();
    expect(tabNames()).toEqual(["Company", "Branches", "Categories"]);
    expect(screen.queryByRole("region", { name: "approvals" })).toBeNull();
  });

  it.each(["FINANCE", "MAINTENANCE", "PURCHASING"] as const)("keeps the approvals with only %s on", async (code) => {
    await as("ADMIN", { modules: ["CORE", code], tab: "approvals" });
    expect(await screen.findByRole("region", { name: "approvals" })).toBeTruthy();
  });

  it("opens Branches at its tab, with the form its button opens", async () => {
    await as("DIRECTOR", { tab: "branches" });
    expect(await screen.findByRole("region", { name: "branches" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: i18n.t("commands.create-branch.label") }));
    expect(screen.getByRole("dialog", { name: "create-branch" })).toBeTruthy();
  });

  it("leaves an Administrator who follows a Branches link to that screen's own reason", async () => {
    await as("ADMIN", { tab: "branches" });
    expect(await screen.findByRole("region", { name: "branches" })).toBeTruthy();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("lets the Director create a category, and an Administrator only read them (ADR-0013)", async () => {
    await as("DIRECTOR", { tab: "categories" });
    const list = await screen.findByRole("region", { name: "categories" });
    await userEvent.click(screen.getByRole("button", { name: "Create a category" }));
    expect(within(list).getByRole("dialog", { name: "create-category" })).toBeTruthy();
    cleanup();

    await as("ADMIN", { tab: "categories" });
    await screen.findByRole("region", { name: "categories" });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each(["FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"] as const)(
    "shows %s a denial and never a section, so no read is asked for",
    async (role) => {
      for (const tab of [undefined, "branches", "categories", "approvals"]) {
        await as(role, tab === undefined ? {} : { tab });
        expect(await screen.findByText("Your role does not allow this action.")).toBeTruthy();
        expect(screen.queryByRole("region")).toBeNull();
        cleanup();
      }
    },
  );
});
