// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModuleCode, OwedItem, OwedResponse, Role } from "@routiq/contracts";
import { MeCtx } from "@/auth/me.js";
import { sessionStore } from "@/auth/store.js";
import { i18n } from "@/i18n/index.js";
import { makeOwed } from "@/test/settlements.js";
import { MyBalanceCard } from "./MyBalanceCard.js";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  Link: ({ children, params, search }: { children?: ReactNode; params: { assetId: string }; search: { panel: string } }) => (
    <a href={`/assets/${params.assetId}/maintenance?panel=${search.panel}`}>{children}</a>
  ),
}));

const session = { username: "herve", workspaceSlug: "ngwa" };
const own = (settlementId: string, over: Partial<OwedItem>) => makeOwed({ settlementId, isYou: true, canPay: false, ...over });
const ITEMS = [
  own("s1", { owed: { kind: "GIVE", amountMinor: 35_000 } }),
  own("s2", { owed: { kind: "GIVE", amountMinor: 35_000 }, workOrder: { id: "wo-8", number: 8, description: "Batterie" } }),
  own("s3", { owed: { kind: "TAKE_BACK", amountMinor: 13_000 }, workOrder: { id: "wo-9", number: 9, description: "Vidange" } }),
];
const TOTALS: OwedResponse["totals"] = [
  { kind: "GIVE", currency: "XAF", count: 2, amountMinor: 70_000 },
  { kind: "TAKE_BACK", currency: "XAF", count: 1, amountMinor: 13_000 },
];

let answer: OwedResponse;
let asked: string[];
beforeAll(() => i18n.changeLanguage("en"));
afterAll(() => i18n.changeLanguage("fr-CM"));
beforeEach(() => {
  answer = { items: ITEMS, nextCursor: null, totals: TOTALS };
  asked = [];
  sessionStore.save({ ...session, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  vi.stubGlobal("fetch", async (path: string) => {
    asked.push(path);
    return Response.json(answer);
  });
});
afterEach(() => {
  cleanup();
  sessionStore.logout(session);
  vi.unstubAllGlobals();
});

function show(role: Role = "TECHNICIAN", enabledModules: ModuleCode[] = ["CORE", "FINANCE", "MAINTENANCE"]) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeCtx.Provider value={{ role, timezone: "Africa/Douala", enabledModules } as never}>
        <MyBalanceCard />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
}

describe("What the cash desk and the technician owe each other (ADR-0019)", () => {
  it("says both amounts, never their difference, each opening to its own repairs", async () => {
    show();
    const owedToThem = await screen.findByRole("button", { name: /The cash desk owes you 70.000.FCFA/ });
    const toGiveBack = screen.getByRole("button", { name: /You have 13.000.FCFA to give back to the cash desk/ });
    expect(document.body.textContent).not.toMatch(/57.000/);
    expect(screen.queryByRole("link")).toBeNull();

    const user = userEvent.setup();
    await user.click(owedToThem);
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual([
      expect.stringMatching(/VH003 · Freins avant.*35.000.FCFA/),
      expect.stringMatching(/VH003 · Batterie.*35.000.FCFA/),
    ]);
    await user.click(owedToThem);
    await user.click(toGiveBack);
    const list = document.getElementById(toGiveBack.getAttribute("aria-controls")!)!;
    expect(within(list).getByRole("link").getAttribute("href")).toMatch(/maintenance\?panel=work_order:wo-9$/);
  });

  it("takes no room when nothing is owed", async () => {
    answer = { items: [], nextCursor: null, totals: [] };
    const { container } = show();
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(container.innerHTML).toBe("");
  });

  it.each<[string, Role, ModuleCode[]]>([
    ["Money is off", "TECHNICIAN", ["CORE", "MAINTENANCE"]],
    ["the reader has Money's own list", "CASHIER", ["CORE", "FINANCE", "MAINTENANCE"]],
  ])("asks for nothing when %s", (_case, role, modules) => {
    const { container } = show(role, modules);
    expect(container.innerHTML).toBe("");
    expect(asked).toEqual([]);
  });
});
