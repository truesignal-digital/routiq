// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FinanceTracePart, FinanceTraceResponse } from "@routiq/contracts";
import { sessionStore } from "../../auth/store.js";
import { i18n } from "../../i18n/index.js";
import { TraceLink } from "./TraceLink.js";
import { isMoneyTrace, traceSearch } from "./useMoneyTrace.js";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, params, children, className }: { to: string; params?: Record<string, string>; children?: ReactNode; className?: string }) => (
    <a href={Object.entries(params ?? {}).reduce((path, [key, value]) => path.replace(`$${key}`, value), to)} className={className}>
      {children}
    </a>
  ),
}));

const FUEL = { code: "FUEL", labelFr: "Carburant", labelEn: "Fuel" };
const TRUCK = "00000000-0000-4000-8000-000000000014";
const ENTRY = "00000000-0000-4000-8000-000000000101";
const WAITING = "00000000-0000-4000-8000-000000000102";
const identity = { username: "emilienne", workspaceSlug: "transports-ngwa" };
const figure = { from: "2026-12-01", to: "2026-12-24" } as const;

const line = {
  direction: "EXPENSE" as const,
  economicDate: "2026-12-22",
  category: FUEL,
  counterpartyName: "Total Bonabéri",
  assetCodes: ["T-014"],
  stockMovement: null,
};

function trace(over: Partial<FinanceTraceResponse>, waiting = false): FinanceTraceResponse {
  return {
    currency: "XAF",
    of: "PROFIT",
    ...figure,
    vehicle: null,
    category: null,
    amountMinor: 0,
    entryCount: 0,
    level: "DIRECTIONS",
    parts: [],
    notCounted: {
      waiting: waiting
        ? {
            count: 1,
            amountMinor: 310_000,
            revenueMinor: 0,
            expenseMinor: 310_000,
            entries: [
              {
                ...line,
                entryId: WAITING,
                entryNumber: "DLA-2026-00006",
                description: "Brake pads",
                amountMinor: 310_000,
                waitsFor: [{ name: "Nadège E.", role: "FINANCE", isYou: false }],
                others: 0,
              },
            ],
          }
        : { count: 0, amountMinor: 0, revenueMinor: 0, expenseMinor: 0, entries: [] },
      otherCurrencyEntries: 0,
    },
    ...over,
  };
}

const profit = trace(
  {
    amountMinor: 200_000,
    entryCount: 3,
    parts: [
      { kind: "DIRECTION", direction: "REVENUE", amountMinor: 500_000, entryCount: 1 },
      { kind: "DIRECTION", direction: "EXPENSE", amountMinor: -300_000, entryCount: 2 },
    ],
  },
  true,
);
const expenses = trace({
  of: "EXPENSE",
  amountMinor: 300_000,
  entryCount: 2,
  level: "CATEGORIES",
  parts: [{ kind: "CATEGORY", category: FUEL, amountMinor: 300_000, entryCount: 2 }],
});
const entryPart: FinanceTracePart = {
  ...line,
  kind: "ENTRY",
  entryId: ENTRY,
  entryNumber: "DLA-2026-00001",
  description: "Full tank before Yaoundé",
  amountMinor: 250_000,
  wholeAmountMinor: 400_000,
  cancelled: false,
};
const fuel = trace({
  of: "EXPENSE",
  category: FUEL,
  amountMinor: 300_000,
  entryCount: 2,
  level: "ENTRIES",
  parts: [entryPart, { kind: "REST", amountMinor: 50_000, entryCount: 1 }],
});

const detail = {
  id: ENTRY,
  entryNumber: "DLA-2026-00001",
  direction: "EXPENSE",
  status: "POSTED",
  economicDate: "2026-12-22",
  category: FUEL,
  amountMinor: 400_000,
  currency: "XAF",
  description: "Full tank before Yaoundé",
  counterpartyName: "Total Bonabéri",
  recordedBy: { principalId: "p1", displayName: "Clarisse M.", scope: "WORKSPACE" },
  approval: { by: { principalId: "p2", displayName: "Nadège E.", scope: "WORKSPACE" }, at: "2026-12-23T08:00:00.000Z" },
  cancellation: null,
  evidence: { state: "SUPPLIED", artifactCount: 1 },
  evidenceFiles: [{ artifactId: "file-1", mimeType: "image/jpeg", originalFileName: "recu.jpg" }],
  postings: [{ lineNo: 1, assetId: TRUCK, assetCode: "T-014", amountMinor: 400_000, category: FUEL }],
};

const asked: string[] = [];
let answers: (url: URL) => unknown;

beforeAll(async () => {
  await i18n.changeLanguage("en");
});
beforeEach(() => {
  asked.length = 0;
  sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
  answers = (url) => {
    if (url.pathname.endsWith("/download-url")) return { url: "https://files.example/recu.jpg" };
    if (url.pathname.startsWith("/v1/finance/entries/")) return detail;
    if (url.searchParams.get("category") === "FUEL") return fuel;
    return url.searchParams.get("of") === "EXPENSE" ? expenses : profit;
  };
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input, "http://app.test");
    asked.push(`${url.pathname}${url.search}`);
    return new Response(JSON.stringify(answers(url)), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStore.logout(identity);
});
afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

async function openTrace(link: ReactNode = <TraceLink figure={{ of: "PROFIT", ...figure }} />, name = "See how we got this") {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{link}</QueryClientProvider>);
  await userEvent.click(screen.getByRole("button", { name }));
  return screen.findByRole("dialog");
}
const plain = (element: Element | null) => (element?.textContent ?? "").replace(/[\u00a0\u202f]/g, " ");
const rows = () => [...document.querySelectorAll("[data-slot='trace-row']")].map(plain);

describe("the sum behind a figure", () => {
  it("goes from the profit to the entry in one dialog, and back", async () => {
    const user = userEvent.setup();
    await openTrace();
    await screen.findByText("Revenue");
    expect(rows()).toEqual(["Revenue1 entry500 000 FCFA", "Expenses2 entries300 000 FCFA"]);
    expect(plain(document.querySelector("[data-slot='trace-sum']"))).toBe("Profit200 000 FCFA");
    expect(screen.getByText("Taxes and loans not included.")).toBeDefined();

    await user.click(screen.getByRole("button", { name: /^Expenses/ }));
    await user.click(await screen.findByRole("button", { name: /^Fuel/ }));
    await screen.findByText("Full tank before Yaoundé");
    expect(rows()[0]).toBe("Full tank before Yaoundé22 Dec · T-014 · Total BonabériPart of 400 000 FCFA250 000 FCFA");

    await user.click(screen.getByRole("button", { name: /^Full tank/ }));
    const dialog = screen.getByRole("dialog");
    expect(await within(dialog).findByText("Clarisse M.")).toBeDefined();
    expect(within(dialog).getByText("Nadège E., on 23 December 2026")).toBeDefined();
    expect((await within(dialog).findByAltText("Photo of the receipt")).getAttribute("src")).toBe("https://files.example/recu.jpg");
    expect(within(dialog).getByRole("link", { name: "Open the entry" }).getAttribute("href")).toBe(`/finance/entries/${ENTRY}`);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { name: "Fuel" })).toBe(document.activeElement);
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { name: "Expenses" })).toBeDefined();
  });

  it("shows a month's details at once: what the expenses were for, each opening its entries", async () => {
    const user = userEvent.setup();
    const link = <TraceLink month figure={{ of: "PROFIT", from: "2026-11-01", to: "2026-11-30" }}>Nov</TraceLink>;
    await openTrace(link, "Nov");
    const list = await screen.findByRole("list", { name: "Expenses" });
    expect(plain(list)).toContain("Fuel");
    expect(plain(list)).toContain("300 000 FCFA");
    await user.click(within(list).getByRole("button", { name: /^Fuel/ }));
    expect(await screen.findByText("Full tank before Yaoundé")).toBeDefined();
    expect(asked.at(-1)).toContain("from=2026-11-01");
    expect(asked.at(-1)).toContain("category=FUEL");
  });

  it("keeps money to approve below the sum, and names who it waits for", async () => {
    const user = userEvent.setup();
    await openTrace();
    await user.click(await screen.findByRole("button", { name: /Not counted yet in this period: 1 to approve/ }));
    expect(rows()).toEqual(["Brake pads22 Dec · T-014Nadège E. (Finance) has to approve it.310 000 FCFA"]);
  });

  it("lists waiting revenue and waiting expenses each on its own, never one taken off the other", async () => {
    const base = trace({ of: "PROFIT" }, true);
    answers = () => ({
      ...profit,
      notCounted: { ...base.notCounted, waiting: { ...base.notCounted.waiting, count: 2, amountMinor: 810_000, revenueMinor: 500_000 } },
    });
    await openTrace();
    const waiting = await screen.findByRole("button", { name: /Not counted yet in this period: 2 to approve/ });
    expect(plain(waiting)).toContain("Revenue 500 000 FCFAExpenses 310 000 FCFA");
    expect(plain(waiting)).not.toMatch(/190 000|810 000/);
  });

  it("asks for every entry when the last level holds more", async () => {
    const user = userEvent.setup();
    await openTrace(<TraceLink figure={{ of: "EXPENSE", category: "FUEL", ...figure }}>Fuel</TraceLink>, "Fuel");
    await user.click(await screen.findByRole("button", { name: /^Everything else/ }));
    await waitFor(() => expect(asked.at(-1)).toContain("limit=1000"));
    // Asked for all it may: what is still left over is a line of the sum, not a button that does nothing.
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Everything else/ })).toBeNull());
    expect(screen.getByText("Everything else")).toBeTruthy();
  });

  it("names a loss, and adds trucks and company costs up to it", async () => {
    answers = () =>
      trace({
        amountMinor: -120_000,
        entryCount: 4,
        level: "VEHICLES",
        parts: [
          { kind: "VEHICLE", vehicle: { assetId: TRUCK, assetCode: "T-014", registrationNumber: "LT 123 AB" }, amountMinor: -20_000, entryCount: 2 },
          { kind: "NO_VEHICLE", direction: "EXPENSE", amountMinor: -100_000, entryCount: 2 },
        ],
      });
    const user = userEvent.setup();
    await openTrace(<TraceLink figure={{ of: "PROFIT", by: "VEHICLE", ...figure }} />);
    await screen.findByText("T-014");
    expect(rows()).toEqual(["T-014LT 123 AB · 2 entriesLoss 20 000 FCFA", "Company costs2 entries100 000 FCFA"]);
    expect(plain(document.querySelector("[data-slot='trace-sum']"))).toBe("Loss120 000 FCFA");
    await user.click(screen.getByRole("button", { name: /^Company costs/ }));
    await waitFor(() => expect(asked.at(-1)).toContain("assetId=NONE"));
    expect(asked.at(-1)).toContain("of=EXPENSE");
    expect(asked.at(-1)).not.toContain("by=VEHICLE");
  });

  it("says a period has nothing approved instead of showing a zero", async () => {
    answers = () => trace({}, true);
    await openTrace();
    expect(await screen.findByText("Nothing counted: 1–24 December.")).toBeDefined();
    expect(document.querySelector("[data-slot='trace-sum']")).toBeNull();
    expect(screen.getByRole("button", { name: /Not counted yet/ })).toBeDefined();
  });

  it("offers to try again when the sum does not load", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    await openTrace();
    expect(await screen.findByText("Could not load the sum. Try again.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();
  });
});

describe("the trace read", () => {
  it("writes equal figures as one query", () => {
    expect(traceSearch({ of: "EXPENSE", ...figure, exceptCategories: ["TOLL", "FUEL"] })).toBe(
      traceSearch({ ...figure, exceptCategories: ["FUEL", "TOLL"], of: "EXPENSE", branchId: undefined }),
    );
  });

  it("refuses an answer without its sum", () => {
    expect(isMoneyTrace(profit)).toBe(true);
    expect(isMoneyTrace({ ...profit, amountMinor: undefined })).toBe(false);
    expect(isMoneyTrace({ ...profit, notCounted: {} })).toBe(false);
  });
});
