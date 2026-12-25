// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardCard, DashboardLayoutResponse, FinanceOverviewResponse, ModuleCode, Role } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { MoneyCard, type MoneyPage } from "../finance/dashboard/money-page.js";
import { testOverview } from "../finance/dashboard/test-overview.js";
import { i18n } from "../i18n/index.js";
import { useMyDashboard } from "./MyDashboard.js";
import { readDashboardLayout } from "./useDashboardLayout.js";

const identity = { username: "emilienne", workspaceSlug: "transports-ngwa" };
const ALL: ModuleCode[] = ["CORE", "ASSETS", "ACTIVITIES", "FINANCE"];
const LEFT_RIGHT: DashboardLayoutResponse = {
  cards: [
    { card: "result", side: "LEFT" },
    { card: "todo", side: "RIGHT" },
    { card: "spending", side: "LEFT" },
  ],
  version: 2,
};

const server = { layout: { cards: null, version: 0 } as DashboardLayoutResponse, readFails: false, offline: false, held: undefined as Promise<void> | undefined, sent: [] as unknown[] };

async function answer(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (server.offline) throw new TypeError("offline");
  const url = String(input);
  if (url.startsWith("/v1/dashboards/layout")) {
    await server.held;
    return server.readFails ? new Response("{}", { status: 500 }) : Response.json(server.layout);
  }
  if (url === "/v1/commands/arrange-my-dashboard") {
    const body = JSON.parse(String(init?.body)) as { envelope: { expectedVersion: number }; payload: Pick<DashboardLayoutResponse, "cards"> };
    if (body.envelope.expectedVersion !== server.layout.version) {
      return Response.json({ error: { code: "VERSION_CONFLICT", message: "changed" } }, { status: 409 });
    }
    server.sent.push(body.payload.cards);
    server.layout = { cards: body.payload.cards, version: server.layout.version + 1 };
    return Response.json({ commandId: "c", recordId: "r", rowVersion: server.layout.version, warnings: [], idempotentReplay: false });
  }
  return new Response("{}", { status: 404 });
}

function Screen({ overview, failed }: { overview: FinanceOverviewResponse | undefined; failed: boolean }) {
  const page = { overview, failed: failed ? "failed" : null } as unknown as MoneyPage;
  const { action, board, notice } = useMyDashboard(page);
  return (
    <>
      {action}
      {board((card: DashboardCard) => (
        <MoneyCard slot={card} title={card} ready>
          {card}
        </MoneyCard>
      ))}
      {notice}
    </>
  );
}

function open({ role = "DIRECTOR" as Role, modules = ALL, moneyFailed = false, moneyRead = true } = {}) {
  const me = { role, enabledModules: modules, enabledPresets: [], branchScope: "ALL" } as unknown as MeContext;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MeCtx.Provider value={me}>
        <Screen overview={moneyRead && !moneyFailed ? testOverview() : undefined} failed={moneyFailed} />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
}

const columns = () =>
  [...document.querySelectorAll("[data-slot='column']")].map((column) =>
    [...column.querySelectorAll("[data-card]")].map((card) => card.getAttribute("data-card")),
  );
const grip = (name: string) => screen.findByRole("button", { name: `Move or remove: ${name}` });
const phone = () =>
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));

beforeEach(async () => {
  await i18n.changeLanguage("en");
  sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
  Object.assign(server, { layout: structuredClone(LEFT_RIGHT), readFails: false, offline: false, held: undefined, sent: [] });
  localStorage.removeItem("routiq.dashboard.v1");
  vi.stubGlobal("fetch", vi.fn(answer));
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  sessionStore.logout(identity);
  vi.unstubAllGlobals();
});

describe("arranging the Dashboard where it stands", () => {
  it("shows the person's own layout, each card with a handle and no button to start editing", async () => {
    open();
    await grip("Result");
    expect(columns()).toEqual([["result", "spending"], ["todo"]]);
    expect(screen.getAllByRole("button", { name: /^Move or remove/ })).toHaveLength(3);
    expect(screen.queryByRole("button", { name: /edit/i })).toBeNull();
  });

  it("moves a card from its handle's menu, saves it, and keeps the focus on the handle", async () => {
    open();
    await userEvent.click(await grip("Result"));
    const menu = within(await screen.findByRole("menu"));
    expect(menu.queryByRole("menuitem", { name: "Move up" })).toBeNull();
    await userEvent.click(menu.getByRole("menuitem", { name: "Move down" }));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(columns()).toEqual([["spending", "result"], ["todo"]]);
    await waitFor(async () => expect(document.activeElement).toBe(await grip("Result")));
  });

  it("moves a card to the other column on a computer, and offers no column on a phone", async () => {
    open();
    await userEvent.click(await grip("Result"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Move to the other column" }));
    await waitFor(() => expect(columns()).toEqual([["spending"], ["result", "todo"]]));
    cleanup();
    phone();
    open();
    await userEvent.click(await grip("Result"));
    expect(await screen.findByRole("menuitem", { name: "Move down" })).toBeDefined();
    expect(screen.queryByRole("menuitem", { name: "Move to the other column" })).toBeNull();
  });

  it("picks a card up with Space and gives it back with Escape, without saving", async () => {
    open();
    const handle = await grip("Result");
    handle.focus();
    fireEvent.keyDown(handle, { code: "Space", key: " " });
    await waitFor(() => expect(document.querySelector("[data-slot='dashboard-held']")?.textContent).toBe("Result"));
    // dnd-kit listens for the next key a tick after the first.
    await new Promise((resolve) => setTimeout(resolve));
    fireEvent.keyDown(document, { code: "Escape", key: "Escape" });
    expect(await screen.findByText("Move cancelled: Result.")).toBeDefined();
    expect(server.sent).toEqual([]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("picks a card up when a finger stays on the handle, and not when a thumb starts a scroll there", async () => {
    phone();
    open();
    const handle = await grip("Result");
    const held = () => document.querySelector("[data-slot='dashboard-held']");
    const past = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
    fireEvent.touchStart(handle, { touches: [{ clientX: 10, clientY: 10 }] });
    fireEvent.touchMove(handle, { touches: [{ clientX: 10, clientY: 90 }] });
    await past(300);
    expect(held()).toBeNull();
    fireEvent.touchEnd(handle);
    fireEvent.touchStart(handle, { touches: [{ clientX: 10, clientY: 10 }] });
    await past(300);
    expect(held()?.textContent).toBe("Result");
    fireEvent.touchCancel(handle);
    // dnd-kit keeps the click that follows a drag for 50 ms.
    await past(60);
    expect(held()).toBeNull();
    expect(server.sent).toEqual([]);
  });
});

describe("Customize", () => {
  const customize = async () => {
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Customize" }).disabled).toBe(false));
    await userEvent.click(screen.getByRole("button", { name: "Customize" }));
    return within(await screen.findByRole("dialog"));
  };

  it("is there for someone who never changed anything, on the default for their role", async () => {
    server.layout = { cards: null, version: 0 };
    open({ role: "FINANCE" });
    const dialog = await customize();
    expect(columns().flat().sort()).toEqual(["latest", "result", "spending", "todo"]);
    expect(dialog.getByRole("checkbox", { name: "To do" }).getAttribute("aria-checked")).toBe("true");
    expect(dialog.getByRole("checkbox", { name: "Fleet" }).getAttribute("aria-checked")).toBe("false");
    // Already the default: nothing to go back to.
    expect(dialog.queryByRole("button", { name: "Back to the default" })).toBeNull();
  });

  it("adds a card, takes one off, and goes back to the default", async () => {
    open();
    const dialog = await customize();
    await userEvent.click(dialog.getByRole("checkbox", { name: "Fleet" }));
    await waitFor(() => expect(columns()).toEqual([["result", "spending"], ["todo", "fleet"]]));
    await userEvent.click(dialog.getByRole("checkbox", { name: "Result" }));
    await waitFor(() => expect(columns()).toEqual([["spending"], ["todo", "fleet"]]));
    await userEvent.click(dialog.getByRole("button", { name: "Back to the default" }));
    await waitFor(() => expect(server.sent.at(-1)).toBeNull());
    expect(columns().flat()).toContain("months");
  });

  it("never offers a card the reader's modules do not have, nor draws one stored before", async () => {
    server.layout = { cards: [{ card: "trucks", side: "LEFT" }, { card: "result", side: "LEFT" }], version: 1 };
    open({ modules: ["CORE", "FINANCE"] });
    const dialog = await customize();
    expect(columns()).toEqual([["result"], []]);
    expect(dialog.queryByRole("checkbox", { name: /Vehicles|Fleet|Branches/ })).toBeNull();
  });
});

describe("a layout that is not on the account", () => {
  const status = () => document.querySelector<HTMLElement>("[data-slot='layout-status']");
  const moveDown = async () => {
    await userEvent.click(await grip("Result"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Move down" }));
  };

  it("stays on screen with the reason when the connection drops, and is sent when it is back", async () => {
    open();
    await grip("Result");
    server.offline = true;
    await moveDown();
    await waitFor(() => expect(status()?.textContent).toContain("Your layout is not saved."));
    expect(columns()[0]).toEqual(["spending", "result"]);
    server.offline = false;
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(status()).toBeNull());
    expect(server.sent).toHaveLength(1);
  });

  it("asks which to keep when another device changed it", async () => {
    open();
    await grip("Result");
    server.layout = { cards: [{ card: "months", side: "LEFT" }], version: 7 };
    await moveDown();
    await waitFor(() => expect(status()?.textContent).toContain("Your dashboard changed on another device."));
    expect(columns()[0]).toEqual(["spending", "result"]);
    await userEvent.click(screen.getByRole("button", { name: "Use the other" }));
    await waitFor(() => expect(columns()).toEqual([["months"], []]));
    expect(server.sent).toEqual([]);
  });

  it("shows the default, without a way to change it, when the account's could not be read", async () => {
    server.readFails = true;
    open();
    await waitFor(() => expect(status()?.textContent).toContain("Your layout is not lost."));
    expect(columns().flat()).toContain("result");
    expect(screen.queryByRole("button", { name: /^Move or remove/ })).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Customize" }).disabled).toBe(true);
  });

  it("says once that the money can't be read, where its first card was, and keeps the cards that need none", async () => {
    open({ moneyFailed: true });
    await grip("To do");
    expect(columns()).toEqual([["result"], ["todo"]]);
    expect(document.querySelector("[data-card='result']")?.textContent).toBe("failed");
  });
});

describe("the page before its reads are in", () => {
  /** The layout read stays open until the test ends it. */
  const hold = () => {
    let release = () => {};
    server.held = new Promise((resolve) => (release = resolve));
    return release;
  };
  const visit = async () => {
    open();
    await grip("Result");
    cleanup();
  };

  it("draws the arrangement last seen on this device at once, and lets nobody change it until the account's is read", async () => {
    await visit();
    const release = hold();
    open({ moneyRead: false });
    expect(columns()).toEqual([["result", "spending"], ["todo"]]);
    expect(screen.queryByRole("button", { name: /^Move or remove/ })).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Customize" }).disabled).toBe(true);
    release();
    await grip("Result");
  });

  it("draws no card before the arrangement on a device that never showed it", async () => {
    const release = hold();
    open();
    expect(columns()).toEqual([]);
    release();
    await grip("Result");
  });

  it("never shows one person's cards, or one company's, to another", async () => {
    await visit();
    for (const other of [{ ...identity, username: "clarisse" }, { ...identity, workspaceSlug: "transports-moungo" }]) {
      sessionStore.save({ ...other, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
      const release = hold();
      open();
      expect(columns()).toEqual([]);
      cleanup();
      release();
      sessionStore.logout(other);
    }
  });

  it("follows the account when another device changed it", async () => {
    await visit();
    server.layout = { cards: [{ card: "months", side: "RIGHT" }], version: 3 };
    open();
    expect(columns().flat()).toContain("result");
    await waitFor(() => expect(columns()).toEqual([[], ["months"]]));
  });

  it("says the arrangement is the last one known when the account's can't be read", async () => {
    await visit();
    server.readFails = true;
    open();
    await waitFor(() => expect(document.querySelector("[data-slot='layout-status']")?.textContent).toContain("last arrangement"));
    expect(columns()).toEqual([["result", "spending"], ["todo"]]);
  });
});

describe("the stored layout", () => {
  it("skips a card or a side this version does not know, and refuses anything else", () => {
    const known = { card: "result", side: "LEFT" };
    expect(readDashboardLayout({ cards: [known, { card: "weather", side: "LEFT" }, { card: "todo", side: "TOP" }], version: 1 })).toEqual({
      cards: [known],
      version: 1,
    });
    expect(readDashboardLayout({ cards: null, version: 0 })).toEqual({ cards: null, version: 0 });
    expect(readDashboardLayout({ cards: "result", version: 1 })).toBeUndefined();
    expect(readDashboardLayout({ cards: [] })).toBeUndefined();
  });
});
