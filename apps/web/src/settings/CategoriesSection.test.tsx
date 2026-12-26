// @vitest-environment jsdom
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModuleCode, Role } from "@routiq/contracts";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { category } from "../test/company.js";
import { fakeClient } from "../test/form-harness.js";
import { canRetire, categoryCode, categoryKindsFor } from "./categories.js";

const me = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("../auth/me.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth/me.js")>()),
  useMeContext: () => me.value,
}));
const { CategoriesSection } = await import("./CategoriesSection.js");

const sessionIdentity = { username: "awa", workspaceSlug: "ngwa" };
const tolls = category({
  kind: "EXPENSE_CATEGORY",
  code: "TOLLS",
  labelFr: "Péages",
  labelEn: "Tolls",
  profitabilityLayer: "DIRECT",
  rowVersion: 3,
});
const tanker = category({ kind: "ASSET_CLASS", code: "TANKER", labelFr: "Citerne", labelEn: "Tanker", active: false });
const washing = category({ kind: "ACTIVITY_TYPE", code: "WASH", labelFr: "Lavage", labelEn: "Washing" });
const ALL = [tolls, washing, tanker];

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} }),
  });
});
beforeEach(() => {
  sessionStore.save({ ...sessionIdentity, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(url.includes("/v1/history/") ? { items: [], people: [], nextCursor: null } : { categories: ALL }),
    ),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStore.logout(sessionIdentity);
});

describe("Company settings → Categories (#356)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  function open(role: Role, modules: ModuleCode[] = ["CORE", "ASSETS", "FINANCE", "ACTIVITIES"]) {
    me.value = { role, enabledModules: modules };
    const client = fakeClient();
    function Page() {
      const [creating, setCreating] = useState(false);
      return (
        <>
          <button onClick={() => setCreating(true)}>create</button>
          <CategoriesSection creating={creating} onCreated={() => setCreating(false)} client={client} />
        </>
      );
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Page />
      </QueryClientProvider>,
    );
    return { client, user: userEvent.setup() };
  }
  const row = async (name: string) => (await screen.findByText(name)).closest("tr")!;

  it("says each category's list and state, and where a financial one counts", async () => {
    open("ADMIN");
    expect(within(await row("Tolls")).getByText("Expense category · Direct")).toBeTruthy();
    expect(within(await row("Tolls")).getByText("Active")).toBeTruthy();
    expect(within(await row("Tanker")).getByText("Inactive")).toBeTruthy();
  });

  it("leaves out the lists of a module that is off", async () => {
    open("DIRECTOR", ["CORE", "ASSETS"]);
    await row("Tanker");
    expect(screen.queryByText("Tolls")).toBeNull();
    expect(screen.queryByText("Washing")).toBeNull();
  });

  it("offers an Administrator the history and no change (ADR-0013)", async () => {
    const { user } = open("ADMIN");
    await user.click(within(await row("Tolls")).getByRole("button", { name: i18n.t("dataTable.actions") }));
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["History"]);
  });

  it("opens the history of the category that was picked", async () => {
    const { user } = open("DIRECTOR");
    await user.click(within(await row("Tolls")).getByRole("button", { name: i18n.t("dataTable.actions") }));
    await user.click(await screen.findByRole("menuitem", { name: "History" }));
    expect(await screen.findByRole("dialog", { name: "Record history" })).toBeTruthy();
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes(`/category/${tolls.id}`))).toBe(true),
    );
  });

  it.each([
    ["Washing", "Deactivate category", "deactivate-category", washing],
    ["Tanker", "Reactivate category", "reactivate-category", tanker],
  ])("asks before it changes %s's state, at the version on screen", async (name, action, command, target) => {
    const { client, user } = open("DIRECTOR");
    await user.click(within(await row(name)).getByRole("button", { name: i18n.t("dataTable.actions") }));
    await user.click(await screen.findByRole("menuitem", { name: action }));
    const question = await screen.findByRole("dialog", { name: action });
    expect(question.textContent).toContain(name);
    expect(client.seen).toHaveLength(0);
    await user.click(within(question).getByRole("button", { name: action }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({
      name: command,
      payload: { categoryId: target.id },
      envelope: { expectedVersion: target.rowVersion },
    });
  });
});

describe("category rules", () => {
  it("makes a stable code from the French name, and never one already used", () => {
    expect(categoryCode("Péages & ponts", new Set())).toBe("PEAGES_PONTS");
    expect(categoryCode("20 pieds", new Set())).toBe("C_20_PIEDS");
    expect(categoryCode("Citerne", new Set(["CITERNE", "CITERNE_2"]))).toBe("CITERNE_3");
    expect(categoryCode("é".repeat(60), new Set(["E".repeat(40)]))).toMatch(/^E{38}_2$/);
  });

  it("keeps the categories the app books to itself", () => {
    expect(canRetire(tolls)).toBe(true);
    expect(categoryKindsFor(["CORE"])).toEqual(["SUPPLIER_TYPE"]);
  });
});
