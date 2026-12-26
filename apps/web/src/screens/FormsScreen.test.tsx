// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { MODULE_CODES, type Role } from "@routiq/contracts";
import { MeCtx } from "@/auth/me.js";
import { sessionStore } from "@/auth/store.js";
import { i18n } from "@/i18n/index.js";
import "@/modules/app-shell.js";
import type { Paper, PaperContext } from "@/print/paper.js";
import { applyNavigate, currentSearch, resetSearch, useTestSearch } from "@/test-router.js";
import { factsOf, paperIn, paperReader } from "@/test/paper.js";
import { ENTRY_ID, makeDetail, PAYMENT_ID, SETTLEMENT_ID } from "@/test/settlements.js";
import { FormRecordsScreen } from "./FormRecordsScreen.js";
import { FormsScreen } from "./FormsScreen.js";

const { params, papers, build } = vi.hoisted(() => ({
  params: { form: "payment" },
  papers: [] as unknown[],
  build: { context: undefined as unknown },
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  Link: ({
    children,
    to,
    params,
    ...rest
  }: {
    children?: ReactNode;
    to: string;
    params?: { form: string };
    "aria-label"?: string;
  }) => (
    <a href={params ? to.replace("$form", params.form) : to} aria-label={rest["aria-label"]}>
      {children}
    </a>
  ),
  useNavigate: () => applyNavigate,
  useSearch: () => useTestSearch(),
  getRouteApi: () => ({ useParams: () => params, useSearch: () => useTestSearch() }),
}));
vi.mock("@/shell/record-crumb.js", () => ({ useRecordCrumb: () => undefined }));
vi.mock("@/print/usePrint.js", () => ({
  usePrinting: () => false,
  usePrint: () => async (make: (context: PaperContext) => Promise<Paper>) => {
    papers.push(await make(build.context as PaperContext));
  },
}));

const session = { username: "clarisse", workspaceSlug: "ngwa" };
const payment = {
  id: PAYMENT_ID,
  settlementId: SETTLEMENT_ID,
  direction: "OUT",
  amountMinor: 20_000,
  currency: "XAF",
  method: "CASH",
  paidOn: "2026-12-21",
  party: { kind: "PERSON", personId: null, name: "Hervé" },
  branchId: "55555555-5555-4555-8555-555555555555",
  cancelled: false,
  asset: { id: "11111111-1111-4111-8111-111111111113", assetCode: "VH003" },
  workOrder: null,
};
let asked: URL[];

beforeAll(async () => {
  await i18n.changeLanguage("en");
  build.context = await paperIn("en");
});
afterAll(() => i18n.changeLanguage("fr-CM"));
beforeEach(() => {
  asked = [];
  papers.length = 0;
  resetSearch();
  sessionStore.save({ ...session, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  vi.stubGlobal("fetch", async (path: string) => {
    const url = new URL(path, "http://test");
    asked.push(url);
    if (url.pathname === "/v1/finance/payments") return Response.json({ items: [payment], nextCursor: null });
    return new Response("{}", { status: 503 });
  });
});
afterEach(() => {
  cleanup();
  sessionStore.logout(session);
  vi.unstubAllGlobals();
});

async function show(role: Role, page: ReactNode) {
  // A list loads its code when it is first drawn.
  await act(async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MeCtx.Provider value={paperReader({ role, enabledModules: [...MODULE_CODES] })}>{page}</MeCtx.Provider>
      </QueryClientProvider>,
    );
  });
  return userEvent.setup();
}

it("prints a blank form from the page, and links to the records of the others", async () => {
  const user = await show("DIRECTOR", <FormsScreen />);
  const rows = screen.getAllByRole("listitem");
  expect(rows).toHaveLength(11);
  const trip = within(rows[0]!);
  await user.click(trip.getByRole("button", { name: /^Print a blank form, / }));
  await waitFor(() => expect(papers).toHaveLength(1));
  expect(papers[0]).toMatchObject({ number: null, date: null, responsible: null });
  expect(screen.getByRole("link", { name: "Choose and print, Proof of payment" }).getAttribute("href")).toBe("/forms/payment");
  expect(screen.getByRole("link", { name: "Open and print, Vehicle QR codes" }).getAttribute("href")).toBe("/assets/codes");
});

it("lists a form's records, searches them on the server and prints one from its line", async () => {
  params.form = "payment";
  const settlement = makeDetail({
    payments: [{ ...payment, recordedBy: "Clarisse", recordedAt: "2026-12-21T09:00:00.000Z", reversesPaymentId: null } as never],
  });
  const answer = globalThis.fetch;
  vi.stubGlobal("fetch", async (path: string) => {
    if (path.includes(`/v1/finance/owed/${SETTLEMENT_ID}`)) return Response.json(settlement);
    if (path.includes(ENTRY_ID)) {
      return Response.json({ id: ENTRY_ID, entryNumber: "DLA-2026-00009", direction: "EXPENSE", description: "Freins avant" });
    }
    return answer(path);
  });
  const user = await show("CASHIER", <FormRecordsScreen />);
  await user.click(await screen.findByRole("button", { name: "Print, Hervé" }));
  await waitFor(() => expect(papers).toHaveLength(1));
  const paper = papers[0] as Paper;
  expect(paper.title).toBe("Proof of payment");
  expect(paper.date).toContain("2026");
  expect(JSON.stringify(factsOf(paper))).toContain("DLA-2026-00009");
  await user.type(screen.getByRole("searchbox"), "akwa");
  await waitFor(() => expect(currentSearch().search).toBe("akwa"));
  await waitFor(() => expect(asked.at(-1)?.searchParams.get("search")).toBe("akwa"));
});

it("tells a role that may not print a form, and shows the way back", async () => {
  params.form = "payment";
  await show("DRIVER", <FormRecordsScreen />);
  expect(screen.getByText("There is no form for you to print here.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "See all the forms" })).toBeTruthy();
  expect(asked).toEqual([]);
});
