// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandSubmission, ImportResponse, ImportRow, Role } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import type { CommandClient } from "../commands/instance.js";
import { i18n } from "../i18n/index.js";
import { applyNavigate, currentSearch, resetSearch, useTestSearch } from "../test-router.js";
import { openSelect } from "../test-select.js";
import { IMPORT_ID, importRow, openImport, ROW_ID } from "../test/import.js";
import { ImportScreen } from "./ImportScreen.js";
import type { ImportTotal } from "./useImports.js";

const went = vi.hoisted(() => ({ to: vi.fn() }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  Link: ({ to, children, ...rest }: { to: string; children?: ReactNode; "aria-current"?: "page" }) => (
    <a href={to} aria-current={rest["aria-current"]}>{children}</a>
  ),
  useNavigate: () => (options: { to: string }) => {
    went.to(options.to);
    applyNavigate(options);
  },
  useParams: () => ({ importId: IMPORT_ID }),
  useSearch: () => useTestSearch(),
}));
vi.mock("../shell/record-crumb.js", () => ({ useRecordCrumb: () => undefined }));

const identity = { username: "import-test", workspaceSlug: "import-test" };
const viewer: MeContext = {
  workspaceId: "11111111-1111-4111-8111-111111111119",
  principalId: "22222222-2222-4222-8222-222222222222",
  principalType: "HUMAN",
  membershipId: "33333333-3333-4333-8333-333333333333",
  role: "DIRECTOR",
  branchScope: "ALL",
  enabledModules: ["CORE", "ASSETS"],
  enabledPresets: ["TRUCKING"],
  timezone: "Africa/Douala",
  displayName: "Awa Direction",
  workspaceName: "Sotrafret",
};

/** The server: what it answers now, and what a write turns the import into. */
let served: { record: ImportResponse | undefined; rows: ImportRow[]; after?: ImportResponse; refuse?: string };
const submit = vi.fn<(submission: CommandSubmission<unknown>) => Promise<unknown>>();
const client = { submit } as unknown as CommandClient;
const sent = () => {
  const { name, payload, envelope } = submit.mock.calls.at(-1)![0];
  return { name, payload, expectedVersion: envelope.expectedVersion };
};

function show(
  record: ImportResponse | undefined,
  { rows = [], role = "DIRECTOR", cache = new QueryClient({ defaultOptions: { queries: { retry: false } } }) }: { rows?: ImportRow[]; role?: Role; cache?: QueryClient } = {},
) {
  served = { record, rows };
  const fetched = vi.fn(async (input: string) => {
    const url = new URL(String(input), "http://routiq");
    if (url.pathname.endsWith("/rows")) {
      const state = url.searchParams.get("state");
      return Response.json({ rows: served.rows.filter((row) => state === null || row.state === state) });
    }
    return served.record === undefined ? Response.json({}, { status: 404 }) : Response.json(served.record);
  });
  vi.stubGlobal("fetch", fetched);
  render(
    <QueryClientProvider client={cache}>
      <MeCtx.Provider value={{ ...viewer, role }}>
        <ImportScreen client={client} />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
  return fetched;
}

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const settled = (overrides: Partial<ImportResponse> = {}) => {
  const base = openImport();
  return openImport({
    sheets: base.sheets.map((sheet) => ({ ...sheet, columns: sheet.columns.map((column) => ({ ...column, sure: true })) })),
    questions: base.questions.map((question) => ({ ...question, answer: "DLA" })),
    ...overrides,
  });
};

beforeAll(() => i18n.changeLanguage("en"));
afterAll(() => i18n.changeLanguage("fr-CM"));
beforeEach(() => {
  sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
  vi.stubGlobal("scrollTo", vi.fn());
  submit.mockReset().mockImplementation(async () => {
    if (served.refuse !== undefined) return { ok: false, code: served.refuse, status: "REJECTED" };
    served.record = served.after ?? served.record;
    return { ok: true, status: "COMMITTED" };
  });
  went.to.mockReset();
  resetSearch();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStore.logout(identity);
});

describe("who may import, and what is gone", () => {
  it.each(["FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"] as const)("refuses %s without asking the server for the file", (role) => {
    const fetched = show(openImport(), { role });
    expect(screen.getByText("Your role does not allow this action.")).toBeTruthy();
    expect(fetched).not.toHaveBeenCalled();
  });

  it("says an import that was put away is no longer there", async () => {
    show(undefined);
    expect(await screen.findByText(i18n.t("imports.gone"))).toBeTruthy();
  });
});

const agreeToGuess = () => userEvent.click(button("That is right: Genre matches Type"));

describe("columns", () => {
  it("leads from the count of guesses to the first one", async () => {
    show(openImport());
    await userEvent.click(await screen.findByRole("button", { name: "1 column to check" }));
    expect(document.activeElement).toBe(button("That is right: Genre matches Type"));
  });

  it("says nothing about an unmatched column that holds nothing", async () => {
    const [sheet] = openImport().sheets;
    const empty = { index: 3, heading: "Chauffeur", field: null, sure: false, examples: [] };
    show(openImport({ sheets: [{ ...sheet!, columns: [...sheet!.columns.slice(0, 3), empty] }] }));
    await screen.findByText("1 column to check");
    expect(screen.queryByText("ROUTIQ did not recognise this column. It is imported only if you choose what it matches.")).toBeNull();
  });

  it("opens on the columns while one is a guess, and marks only the guess", async () => {
    show(openImport());
    expect(await screen.findByText("1 column to check")).toBeTruthy();
    expect(screen.getAllByText("ROUTIQ suggests this. Is it right?")).toHaveLength(1);
    expect(screen.getByText("ROUTIQ did not recognise this column. It is imported only if you choose what it matches.")).toBeTruthy();
  });

  it("sends every column of the sheet, so agreeing to a guess is a choice on record", async () => {
    show(openImport());
    served.after = settled({ rowVersion: 4 });
    await screen.findByText("1 column to check");
    expect(button("Continue").disabled).toBe(true);
    await agreeToGuess();
    await userEvent.click(button("Continue"));
    expect(sent()).toEqual({
      name: "set-import-columns",
      expectedVersion: 3,
      payload: {
        importId: IMPORT_ID,
        sheets: [
          {
            position: 0,
            included: true,
            headerLine: 4,
            columns: [
              { index: 0, field: "registrationNumber" },
              { index: 1, field: "assetClass" },
              { index: 2, field: "acquisitionAmount" },
              { index: 3, field: null },
            ],
          },
        ],
      },
    });
    expect(currentSearch()).toEqual({ step: "questions" });
  });

  it("does not go on while two columns go to the same place", async () => {
    const user = userEvent.setup();
    show(openImport());
    await openSelect(user, await screen.findByLabelText("Chauffeur"));
    await user.click(await screen.findByRole("option", { name: "Price paid" }));
    expect(screen.getAllByText("Another column already goes here.")).toHaveLength(2);
    expect(button("Continue").disabled).toBe(true);
  });

  it("keeps the person on the columns when the server refuses them", async () => {
    show(openImport());
    served.refuse = "VERSION_CONFLICT";
    await screen.findByText("1 column to check");
    expect(button("Continue").disabled).toBe(true);
    await agreeToGuess();
    await userEvent.click(button("Continue"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(currentSearch()).toEqual({});
  });

  it("agrees once for every sheet with the same heading and the same guess", async () => {
    const [sheet] = openImport().sheets;
    const second = { ...sheet!, position: 1, name: "Juin" };
    const other = { ...sheet!, position: 2, name: "Juillet", columns: sheet!.columns.map((column) => (column.heading === "Genre" ? { ...column, field: "makeCode" } : column)) };
    show(openImport({ sheets: [sheet!, second, other] }));
    await userEvent.click((await screen.findAllByRole("button", { name: "That is right, for the 2 sheets: Genre matches Type" }))[0]!);
    expect(screen.queryAllByRole("button", { name: /^That is right/ })).toHaveLength(1);
    expect(screen.getByText("1 column to check")).toBeTruthy();
  });

  it("never shows what a pay column holds", async () => {
    const [sheet] = openImport().sheets;
    const pay = { index: 3, heading: "Salaire", field: null, sure: true, examples: [], withheld: true as const };
    show(openImport({ sheets: [{ ...sheet!, columns: [...sheet!.columns.slice(0, 3), pay] }] }));
    expect(await screen.findByText("Pay or a secret code: this column was not read.")).toBeTruthy();
    expect(screen.queryByLabelText("Salaire", { selector: "button" })).toBeNull();
  });
});

describe("questions", () => {
  beforeEach(() => resetSearch({ step: "questions" }));

  it("names the rows a question is about", async () => {
    const about = [1, 2, 3, 4, 5].map((line) => ({ sheet: 0, line, cells: [{ field: "registrationNumber", text: `CE ${line} AC` }, { field: "acquisitionAmount", text: "4500500" }] }));
    show(openImport({ questions: [{ code: "hidden-rows", type: "choice", options: [{ code: "INCLUDE" }, { code: "LEAVE_OUT" }], rows: 7, about }] }));
    expect(await screen.findByText(/^Line 1: CE 1 AC · 4.500.500/)).toBeTruthy();
    expect(screen.getByText("and 2 more rows")).toBeTruthy();
    expect(screen.queryByText("Applies to 7 rows.")).toBeNull();
  });

  it("asks about old expenses in their own words, with the day and the francs as people write them", async () => {
    const date = { code: "economicDate", type: "date", required: true } as const;
    const amount = { code: "amountMinor", type: "amount", required: true } as const;
    const about = [{ sheet: 0, line: 8, cells: [{ field: "economicDate", text: "2026-01-28" }, { field: "amountMinor", text: "450500" }, { field: "description", text: "Carburant Janv" }] }];
    show(
      openImport({
        kind: "EXPENSES",
        fields: [date, amount, { code: "description", type: "text" }],
        questions: [{ code: "fuel-twice", type: "choice", options: [{ code: "INCLUDE" }, { code: "LEAVE_OUT" }], rows: 1, about, suggestion: "LEAVE_OUT", seen: "4f1c0a9be2d37c58" }],
      }),
    );
    expect(await screen.findByText(/^Line 8: 28\/01\/2026 · 450.500.FCFA · Carburant Janv$/)).toBeTruthy();
    expect(screen.getByText("1 row seems to repeat fuel already counted fill by fill. Import it?")).toBeTruthy();
    served.after = settled({ rowVersion: 4 });
    await userEvent.click(button("Use No, keep only the fills"));
    await userEvent.click(button("Continue"));
    expect(sent()).toMatchObject({ payload: { answers: [{ question: "fuel-twice", answer: "LEAVE_OUT", seen: "4f1c0a9be2d37c58" }] } });
  });

  it("asks again when rows joined a question the person had answered", async () => {
    const about = [{ sheet: 0, line: 9, cells: [{ field: "assetCode", text: "V-09" }] }];
    show(openImport({ questions: [{ code: "repeats", type: "choice", options: [{ code: "INCLUDE" }, { code: "LEAVE_OUT" }], rows: 3, changed: 1, about }] }));
    expect(await screen.findByText("1 row needs another look since your answer. Please answer again.")).toBeTruthy();
    expect(button("Continue").disabled).toBe(true);
  });

  it("asks before a value is copied down, and sends the answer", async () => {
    show(openImport({ questions: [{ code: "fill-down.0.8", type: "choice", options: [{ code: "COPY" }, { code: "LEAVE_EMPTY" }], rows: 3, heading: "Date achat" }] }));
    served.after = settled({ rowVersion: 4 });
    expect(await screen.findByText("In the column “Date achat”, 3 cells are empty below a value. Fill in the value above?")).toBeTruthy();
    await userEvent.click(screen.getByText("Yes, use the value above"));
    await userEvent.click(button("Continue"));
    expect(sent()).toMatchObject({ payload: { answers: [{ question: "fill-down.0.8", answer: "COPY" }] } });
  });

  it("asks about rows without a date in those words, since the date cannot stay empty", async () => {
    const [parc] = openImport().sheets;
    show(
      openImport({
        kind: "EXPENSES",
        fields: [{ code: "economicDate", type: "date", required: true }],
        sheets: [{ ...parc!, columns: [{ index: 0, heading: "Date", field: "economicDate", sure: true, examples: [] }] }],
        questions: [{ code: "fill-down.0.0", type: "choice", options: [{ code: "COPY" }, { code: "LEAVE_EMPTY" }], rows: 4, heading: "Date" }],
      }),
    );
    expect(await screen.findByText("In the column “Date”, 4 rows have no date. Is it the date of the row above?")).toBeTruthy();
    expect(screen.getByText("No, I will add the dates in Rows")).toBeTruthy();
  });

  it("keeps an answer that is not saved yet while the person looks at another step", async () => {
    show(openImport());
    await userEvent.click(await screen.findByText("Douala"));
    act(() => resetSearch({ step: "columns" }));
    await agreeToGuess();
    act(() => resetSearch({ step: "questions" }));
    expect(screen.getByRole("radio", { checked: true }).closest("label")!.textContent).toContain("Douala");
    act(() => resetSearch({ step: "columns" }));
    expect(button("Continue").disabled).toBe(false);
  });

  it("chooses nothing ahead of the person, and sends the answer once", async () => {
    show(openImport());
    served.after = settled({ rowVersion: 4 });
    const radios = await screen.findAllByRole("radio");
    expect(radios.every((radio) => radio.getAttribute("aria-checked") === "false")).toBe(true);
    expect(button("Continue").disabled).toBe(true);
    await userEvent.click(screen.getByText("Douala"));
    await userEvent.click(button("Continue"));
    expect(sent()).toEqual({
      name: "answer-import-questions",
      expectedVersion: 3,
      payload: { importId: IMPORT_ID, answers: [{ question: "branch", answer: "DLA" }] },
    });
    expect(currentSearch()).toEqual({ step: "rows" });
  });

  it("stays while an answer opens another question", async () => {
    show(openImport());
    served.after = openImport({
      rowVersion: 4,
      questions: [{ ...openImport().questions[0]!, answer: "DLA" }, { code: "in-service-date", type: "date", rows: 3 }],
    });
    await userEvent.click(await screen.findByText("Douala"));
    await userEvent.click(button("Continue"));
    expect(await screen.findByText("Since which date have all these vehicles been in service?")).toBeTruthy();
    expect(currentSearch()).toEqual({ step: "questions" });
    expect(button("Continue").disabled).toBe(true);
  });
});

describe("rows", () => {
  beforeEach(() => resetSearch({ step: "rows" }));

  it("starts with the rows to fix and says why, in words", async () => {
    show(settled(), { rows: [importRow(), importRow({ id: "ready", line: 9, state: "READY", issues: [] })] });
    expect((await screen.findAllByText(/camion benne/)).length).toBeGreaterThan(0);
    expect(screen.queryByText("9")).toBeNull();
    expect(screen.getByText(/1 row to fix/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("UNKNOWN_CHOICE");
  });

  it("does not call a total line a row left out, or its empty cells missing", async () => {
    const total = importRow({ id: "total", line: 31, state: "LEFT_OUT", reason: "TOTAL", original: {}, values: {}, issues: [] });
    show(settled({ counts: { ...openImport().counts, toFix: 0 } }), { rows: [total] });
    expect((await screen.findAllByText("Not a record")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Left out")).toBeNull();
    expect(screen.queryByText("Not recorded")).toBeNull();
  });

  it("settles the same words on all their rows with one answer", async () => {
    const user = userEvent.setup();
    show(
      settled({
        counts: { ...openImport().counts, toFix: 6 },
        problems: [{ field: "assetClass", code: "UNKNOWN_CHOICE", words: "camion benne", rows: 6, lines: [8, 11, 14, 17, 21, 30].map((line) => ({ sheet: 0, line })) }],
      }),
      { rows: [importRow()] },
    );
    const card = (await screen.findByText("Type: “camion benne”")).closest("li")!;
    expect(within(card).getByRole<HTMLButtonElement>("button", { name: "Fix all 6 rows" }).disabled).toBe(true);
    await openSelect(user, within(card).getByLabelText("Replace with"));
    await user.click(await screen.findByRole("option", { name: "Truck" }));
    await user.click(within(card).getByRole("button", { name: "Fix all 6 rows" }));
    expect(sent().payload).toEqual({
      importId: IMPORT_ID,
      changes: [{ type: "SAME_WORDS", field: "assetClass", from: "camion benne", to: "TRUCK" }],
    });
  });

  it("leaves one row out", async () => {
    show(settled(), { rows: [importRow()] });
    await userEvent.click(await screen.findByRole("button", { name: "Actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Leave out" }));
    expect(sent().payload).toEqual({ importId: IMPORT_ID, changes: [{ type: "DECISION", rowIds: [ROW_ID], decision: "SKIP" }] });
  });

  it("brings back a row that an answer left out, also when ROUTIQ already has one like it", async () => {
    show(settled({ counts: { ...openImport().counts, toFix: 0 } }), {
      rows: [
        importRow({ state: "LEFT_OUT", reason: "REPEAT", repeats: { sheet: 0, line: 4 }, seen: "as-shown", issues: [] }),
        importRow({ id: "known", line: 9, state: "EXISTING", seen: "also-shown", issues: [] }),
        importRow({ id: "same", line: 10, state: "EXISTING", issues: [] }),
      ],
    });
    const menus = await screen.findAllByRole("button", { name: "Actions" });
    expect(menus).toHaveLength(2);
    await userEvent.click(menus[0]!);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Import anyway" }));
    expect(sent().payload).toEqual({ importId: IMPORT_ID, changes: [{ type: "BRING_BACK", rowId: ROW_ID, seen: "as-shown" }] });
  });

  it("brings back a row the person left out", async () => {
    show(settled({ counts: { ...openImport().counts, toFix: 0 } }), { rows: [importRow({ state: "LEFT_OUT", reason: "BY_CHOICE", issues: [] })] });
    await userEvent.click(await screen.findByRole("button", { name: "Actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Import anyway" }));
    expect(sent().payload).toEqual({ importId: IMPORT_ID, changes: [{ type: "DECISION", rowIds: [ROW_ID], decision: "IMPORT" }] });
  });
});

/** The figures of the walk, without the smaller ones that name each line. */
const amountsIn = (card: HTMLElement) =>
  [...card.querySelectorAll("dt + dd")].map((amount) => Number(amount.textContent!.replace(/[^\d−]/g, "").replace("−", "-")));

describe("check", () => {
  beforeEach(() => resetSearch({ step: "check" }));

  it("walks from the total written in the file to the total that will be saved", async () => {
    show(settled());
    const card = (await screen.findByText("Price paid: from your total to ours")).closest<HTMLElement>("[data-total]")!;
    expect(amountsIn(card)).toEqual([60_000_000, 10_000_000, 70_000_000, -28_500_000, 41_500_000]);
    expect(within(card).getByText("1 figure typed as text, which Excel did not add")).toBeTruthy();
    expect(within(card).getByText("Line 6")).toBeTruthy();
    expect(within(card).getByText("Line 8")).toBeTruthy();
  });

  it("walks each sheet on its own, and names the amount of each line, when a file has several totals", async () => {
    const [total] = openImport().totals;
    const line = (sheet: number, at: number, amount: number) => ({ sheet, line: at, amount });
    const [parc] = openImport().sheets;
    show(
      settled({
        sheets: [parc!, { ...parc!, position: 1, name: "Yaoundé" }],
        totals: [
          {
            ...total!,
            ready: 41_500_000,
            sheets: [
              { sheet: 0, printed: 20_000_000, toFile: [{ why: "NOT_COUNTED", amount: 3_000_000, rows: 2, lines: [line(0, 5, 1_000_000), line(0, 9, 2_000_000)] }], file: 23_000_000, toReady: [], ready: 23_000_000 },
              { sheet: 1, printed: 18_500_000, toFile: [], file: 18_500_000, toReady: [], ready: 18_500_000 },
            ],
          },
        ],
      }),
    );
    const card = (await screen.findByText("Price paid: from your total to ours")).closest<HTMLElement>("[data-total]")!;
    const [first, second] = [...card.querySelectorAll<HTMLElement>("[data-sheet]")];
    expect(amountsIn(first!)).toEqual([20_000_000, 3_000_000, 23_000_000]);
    expect(within(first!).getByText("Line 9").parentElement!.textContent!.replace(/\s/g, " ")).toContain("2 000 000");
    expect(within(second!).getByRole("heading", { name: "Yaoundé" })).toBeTruthy();
    expect(amountsIn(second!)).toEqual([18_500_000, 18_500_000]);
  });

  it("adds litres as litres and francs as francs, before and after", async () => {
    const [parc] = openImport().sheets;
    const fuel = (over: Partial<ImportResponse>) =>
      settled({
        kind: "FUEL",
        fields: [{ code: "litres", type: "decimal" }, { code: "amountMinor", type: "amount", required: true }],
        groups: [],
        sheets: [parc!, { ...parc!, position: 1, name: "Yaoundé" }],
        totals: [
          {
            field: "litres",
            ready: 6900.3,
            saved: 0,
            sheets: [
              { sheet: 0, toFile: [], file: 0.13, toReady: [{ why: "CHANGED", amount: -0.03, rows: 1, lines: [] }], ready: 0.1 },
              { sheet: 1, toFile: [], file: 6900.2, toReady: [], ready: 6900.2 },
            ],
            unknown: { rows: 0, lines: [] },
          },
        ],
        ...over,
      });
    show(fuel({}));
    const card = (await screen.findByText("Litres: where the total comes from")).closest<HTMLElement>("[data-total]")!;
    const plain = (some: Iterable<Element>) => [...some].map((one) => one.textContent!.replace(/\s/g, " "));
    expect(plain(card.querySelector("[data-whole-file]")!.querySelectorAll("dt + dd"))).toEqual(["6 900.33 L", "− 0.03 L", "6 900.3 L"]);
    expect(plain(document.querySelectorAll('[data-metric="litres"]'))[0]).toContain("6 900.3 L");
    cleanup();

    const totals = { litres: 6900.3, amountMinor: 5_865_000 };
    show(fuel({ status: "CONFIRMED", counts: { ...openImport().counts, ready: 0, toFix: 0, saved: 40 }, run: { state: "FINISHED", total: 40, done: 40, refused: 0 }, result: { records: 40, agreedRecords: 40, waiting: 1, totals, agreedTotals: totals } }));
    expect(await screen.findByText("40 fills saved in Money")).toBeTruthy();
    expect(screen.getByText("1 of them waits for approval in Money and does not count yet.")).toBeTruthy();
    expect(screen.getAllByText("6 900.3 L").length).toBeGreaterThan(0);
  });

  it("says a fill's own km and litres beside what they are compared with", async () => {
    resetSearch({ step: "rows" });
    const fields: ImportResponse["fields"] = [{ code: "litres", type: "decimal" }, { code: "odometer", type: "distance" }];
    const row = importRow({
      state: "READY",
      issues: [],
      original: {},
      waits: true,
      values: { litres: 4500, odometer: 121_780 },
      notes: [{ code: "RECORD_SAYS", field: "odometer", value: 129_100, day: "2026-01-01" }, { code: "ABOVE_TANK", field: "litres", value: 400 }],
    });
    show(openImport({ kind: "FUEL", fields, totals: [], questions: [], groups: [], counts: { ...openImport().counts, toFix: 0 } }), { rows: [row] });
    const said =
      "Odometer: 121 780 km here, but ROUTIQ already has 129 100 km on 1 January 2026. Check which one is right. 4 500 L, but this vehicle's tank holds 400 L. Check the litres. Will wait for approval";
    expect((await screen.findAllByText((_, element) => element?.textContent?.replace(/\s/g, " ") === said)).length).toBeGreaterThan(0);
  });

  it.each(["45,55", "45.55"])("gives the litres of an example row their unit: %s", async (text) => {
    resetSearch({ step: "questions" });
    const about = [{ sheet: 0, line: 3, cells: [{ field: "litres", text }, { field: "vehicle", text: "LT 204 CD" }] }];
    show(openImport({ kind: "FUEL", fields: [{ code: "litres", type: "decimal" }, { code: "vehicle", type: "text" }], questions: [{ code: "litres-decimals", type: "choice", rows: 1, about, options: [{ code: "ROUND" }] }] }));
    expect(await screen.findByText(/^Line 3: 45.55\sL · LT 204 CD$/)).toBeTruthy();
  });

  it("says to write the total of two tanks", async () => {
    resetSearch({ step: "rows" });
    const problems: ImportResponse["problems"] = [{ field: "tankLitres", code: "UNREADABLE", words: "2 x 300", rows: 5, lines: [{ sheet: 0, line: 9 }] }];
    show(openImport({ fields: [{ code: "tankLitres", type: "whole" }], problems }));
    expect(await screen.findByText("write the total in litres. For two 300 L tanks, write 600")).toBeTruthy();
  });

  it("adds the sheets up first, and says which one a gap comes from", async () => {
    const [parc] = openImport().sheets;
    const gap = (amount: number) => ({ why: "FILE_GAP" as const, amount, rows: 0, lines: [] });
    const asText = (amount: number, rows: number) => ({ why: "AS_TEXT" as const, amount, rows, lines: [] });
    const sheets: ImportTotal["sheets"] = [
      { sheet: 0, printed: 100_000, toFile: [asText(20_000, 2)], file: 120_000, toReady: [], ready: 120_000 },
      { sheet: 1, printed: 200_000, toFile: [asText(5_000, 1), gap(-50_000)], file: 155_000, toReady: [{ why: "LEFT_OUT" as const, amount: 45_000, rows: 1, lines: [{ sheet: 1, line: 9, amount: 45_000 }] }], ready: 200_000 },
    ];
    const [total] = openImport().totals;
    const both = [parc!, { ...parc!, position: 1, name: "Juin" }];
    const whole = async (ready: ImportTotal["sheets"]) => {
      show(settled({ sheets: both, totals: [{ ...total!, ready: 320_000, sheets: ready }] }));
      const card = (await screen.findByText(/^Price paid: /)).closest<HTMLElement>("[data-total]")!;
      return card.querySelector<HTMLElement>("[data-whole-file]")!;
    };
    const card = await whole(sheets);
    expect(amountsIn(card)).toEqual([300_000, 25_000, -50_000, 275_000, 45_000, 320_000]);
    expect(within(card).getByText("Your total is more than your rows. ROUTIQ saves the rows.").closest("dl > div")!.textContent).toContain("Juin");
    expect(within(card).getByText("3 figures typed as text, which Excel did not add")).toBeTruthy();
    cleanup();

    // One sheet without a total of its own: the file has none either.
    const { printed: _none, ...without } = sheets[0]!;
    expect(amountsIn(await whole([{ ...without, toFile: [] }, sheets[1]!]))).toEqual([275_000, 45_000, 320_000]);
  });

  it("names every row that stays out, by why, with its line", async () => {
    show(settled({ behind: [{ why: "TO_FIX", rows: 1, lines: [{ sheet: 0, line: 8 }] }, { why: "REPEAT_OTHER", rows: 1, lines: [{ sheet: 0, line: 14 }] }] }));
    const card = (await screen.findByText("Why some rows are not imported")).closest<HTMLElement>("[data-slot=card]")!;
    expect(within(card).getByText("Line 8")).toBeTruthy();
    expect(within(card).getByText("Line 14")).toBeTruthy();
    expect(within(card).getByText(/different in a column that is not imported/)).toBeTruthy();
  });

  it("says which column takes the value above its empty cells", async () => {
    const question = { code: "fill-down.0.8", type: "choice" as const, options: [{ code: "COPY" }, { code: "LEAVE_EMPTY" }], rows: 3, heading: "Date achat" };
    show(settled({ questions: [{ ...question, answer: "COPY" }] }));
    expect(await screen.findByText("In the column “Date achat”, 3 empty cells take the value above.")).toBeTruthy();
  });

  it("names the columns that stay behind", async () => {
    show(settled());
    expect(await screen.findByText("1 column of your file is not imported: Chauffeur.")).toBeTruthy();
  });

  it("says where a value comes from when the file's cell is empty", async () => {
    const corrected = importRow({ line: 20, state: "READY", issues: [], original: {}, values: { assetClass: "TRUCK" }, corrected: { assetClass: "TRUCK" } });
    show(settled({ compared: [corrected] }));
    const table = await screen.findByRole("table", { name: "Line 20" });
    expect(within(table).getByText("Your correction")).toBeTruthy();
  });

  it("asks for the comparison before the tick, and says why the button waits", async () => {
    show(settled({ compared: [importRow({ line: 20, state: "READY", issues: [] })] }));
    const table = await screen.findByRole("table", { name: "Line 20" });
    const box = screen.getByRole("checkbox", { name: /I compared this with my file/ });
    expect(table.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("Compare, then tick the box at the bottom of the page.")).toBeTruthy();
    await userEvent.click(box);
    expect(screen.queryByText("Compare, then tick the box at the bottom of the page.")).toBeNull();
  });

  it("says that a whole import cannot be taken back before the person confirms", async () => {
    show(settled());
    expect(await screen.findByText("You cannot undo the import. Afterwards, you correct records one by one.")).toBeTruthy();
  });

  it("sends the counts the person saw, then shows the result", async () => {
    show(settled());
    served.after = settled({ status: "CONFIRMED", rowVersion: 4, run: { state: "RUNNING", total: 2, done: 0, refused: 0 } } as Partial<ImportResponse>);
    expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Import 2 vehicles" })).disabled).toBe(true);
    await userEvent.click(screen.getByRole("checkbox", { name: /I compared this with my file/ }));
    await userEvent.click(button("Import 2 vehicles"));
    expect(sent()).toEqual({
      name: "confirm-import",
      expectedVersion: 3,
      payload: { importId: IMPORT_ID, seen: { ready: 2, waiting: 0, toFix: 1, existing: 0, leftOut: 0 } },
    });
    expect(await screen.findByRole("progressbar")).toBeTruthy();
    expect(screen.getByText("0 of 2 rows handled")).toBeTruthy();
  });

  it("tells whoever may only prepare the file that Direction confirms it, and shows no button to press", async () => {
    show(settled({ mayConfirm: false }));
    expect(await screen.findByText(/^Only the Director can save past expenses/)).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /I compared this with my file/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Import 2 vehicles" })).toBeNull();
  });

  it("does not confirm while a guess or a question is open", async () => {
    show(openImport());
    expect(await screen.findByText("Finish the columns and the questions first, with their Continue button.")).toBeTruthy();
    expect(button("Import 2 vehicles").disabled).toBe(true);
  });
});

describe("result", () => {
  const finished = (saved: number) =>
    settled({
      status: "CONFIRMED",
      counts: { ...openImport().counts, ready: 0, saved: 2 },
      run: { state: "FINISHED", total: 2, done: 2, refused: 0 },
      result: { records: 2, agreedRecords: 2, totals: { acquisitionAmount: saved }, agreedTotals: { acquisitionAmount: 41_500_000 } },
    } as Partial<ImportResponse>);

  it("puts what was saved beside what was confirmed", async () => {
    show(finished(41_500_000));
    expect(await screen.findByText("What ROUTIQ saved is what you confirmed.")).toBeTruthy();
    expect(screen.getByText("Import done, 1 row left to come back to")).toBeTruthy();
    expect(screen.getByText("Why some rows are not imported")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Continue the import" })).toBeTruthy();
  });

  it("makes every list read before the import be read again, once the rows are saved", async () => {
    const lists = (cache: QueryClient) => cache.getQueryState(["ws", identity.workspaceSlug, "stock", "parts"])?.isInvalidated;
    const before = () => {
      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      cache.setQueryData(["ws", identity.workspaceSlug, "stock", "parts"], []);
      return cache;
    };
    const done = before();
    show(finished(41_500_000), { cache: done });
    await screen.findByText(/^Import done/);
    await waitFor(() => expect(lists(done)).toBe(true));
    cleanup();

    const draft = before();
    show(settled(), { cache: draft });
    await screen.findAllByText("Check");
    expect(lists(draft)).toBe(false);
  });

  it("says once that it stopped, and what is saved so far", async () => {
    show(settled({ status: "CONFIRMED", counts: { ...openImport().counts, ready: 1, saved: 1 }, run: { state: "STOPPED", total: 2, done: 1, refused: 0 } } as Partial<ImportResponse>));
    expect(await screen.findAllByText("The import stopped")).toHaveLength(1);
    expect(screen.getAllByText("1 of 2 rows are handled. Nothing is lost.")).toHaveLength(1);
    expect(screen.getByText("Saved so far")).toBeTruthy();
  });

  it("calls it finished only when no row is left", async () => {
    show({ ...finished(41_500_000), counts: { ...finished(41_500_000).counts, toFix: 0 }, behind: [] });
    expect(await screen.findByText("Import finished")).toBeTruthy();
    expect(screen.queryByText("Why some rows are not imported")).toBeNull();
  });

  it("never calls it the same when the amounts differ", async () => {
    show(finished(13_000_000));
    await screen.findByText(/^Import done/);
    expect(screen.queryByText("What ROUTIQ saved is what you confirmed.")).toBeNull();
    expect(screen.getByText(i18n.t("imports.result.differ"))).toBeTruthy();
  });
});

describe("a stock list of two stores", () => {
  const [parc] = openImport().sheets;
  const store = (position: number, name: string) => ({
    ...parc!,
    position,
    name,
    columns: [
      { index: 0, heading: "Désignation", field: "name", sure: true, examples: ["Filtre à huile"] },
      { index: 1, heading: "Qté", field: "quantity", sure: true, examples: ["1200"] },
    ],
  });
  const at = (sheet: number, line: number) => ({ sheet, line });
  const stock = (overrides: Partial<ImportResponse> = {}) =>
    openImport({
      kind: "STOCK",
      sheets: [store(0, "Magasin Douala"), store(1, "Magasin Yaoundé")],
      fields: [
        { code: "name", type: "text", required: true },
        { code: "quantity", type: "whole", required: true },
        { code: "unit", type: "choice", required: true, choices: [{ code: "PIECE", labelFr: "Pièce", labelEn: "Piece" }] },
        { code: "value", type: "amount", derived: true },
      ],
      questions: [],
      totals: [],
      groups: [],
      ...overrides,
    });
  const row = (overrides: Partial<ImportRow> = {}) =>
    importRow({ sheet: 1, line: 7, original: { name: "Filtre à huile", quantity: "1200" }, values: { name: "Filtre à huile", quantity: 1200, value: 5000 }, issues: [], state: "READY", ...overrides });

  it("names the sheet beside every line, because both sheets have a line 7", async () => {
    resetSearch({ step: "rows" });
    const differs = row({ state: "TO_FIX", issues: [{ field: "unit", code: "DIFFERS_FROM_LINE", other: at(0, 5) }] });
    show(stock({ problems: [{ field: "unit", code: "UNKNOWN_CHOICE", words: "bte", rows: 3, lines: [at(0, 11), at(0, 14), at(1, 7)] }] }), { rows: [differs] });
    expect(await screen.findByText("3 rows: 11, 14 (Magasin Douala), 7 (Magasin Yaoundé)")).toBeTruthy();
    expect((await screen.findAllByText("Unit: line 5 (Magasin Douala) says something else for the same item")).length).toBeGreaterThan(0);
    await userEvent.click(screen.getByText("7 (Magasin Yaoundé)"));
    expect(await screen.findByRole("heading", { name: "Line 7 (Magasin Yaoundé)" })).toBeTruthy();
  });

  it("names the sheet of two columns with one heading, in the questions and in what was chosen", async () => {
    const ask = (sheet: number, answer?: string) => ({
      code: `fill-down.${sheet}.1`,
      type: "choice" as const,
      options: [{ code: "COPY" }, { code: "LEAVE_EMPTY" }],
      rows: 3,
      heading: "Famille",
      ...(answer === undefined ? {} : { answer }),
    });
    resetSearch({ step: "questions" });
    show(stock({ questions: [ask(0), ask(1)] }));
    expect(await screen.findByText(/“Famille \(Magasin Douala\)”/)).toBeTruthy();
    expect(screen.getByText(/“Famille \(Magasin Yaoundé\)”/)).toBeTruthy();
    cleanup();
    resetSearch({ step: "check" });
    show(stock({ questions: [ask(0, "COPY"), ask(1, "COPY")] }));
    expect(await screen.findByText(/Famille \(Magasin Douala\)/)).toBeTruthy();
    expect(screen.getByText(/Famille \(Magasin Yaoundé\)/)).toBeTruthy();
  });

  it("compares what an answer added, and says each column left behind once", async () => {
    resetSearch({ step: "check" });
    const left = { index: 2, heading: "Réf.", field: null, sure: true, examples: ["FH-01"] };
    const sheets = stock().sheets.map((sheet) => ({ ...sheet, columns: [...sheet.columns, left] }));
    show(stock({ sheets: [...sheets, { ...store(2, "Chauffeurs"), included: false }], compared: [row()] }));
    expect(await screen.findByText("1 sheet of your file is not imported: Chauffeurs.")).toBeTruthy();
    expect(await screen.findByText("1 column of your file is not imported: Réf.")).toBeTruthy();
    expect(await screen.findByText("5 000 FCFA", { normalizer: (text) => text.replace(/\s/g, " ") })).toBeTruthy();
  });

  it("says what the file has and what ROUTIQ keeps beside a row", async () => {
    resetSearch({ step: "rows" });
    const noted = row({
      state: "TO_FIX",
      notes: [
        { code: "FILE_SAYS", field: "value", value: 9000 },
        { code: "RECORD_SAYS", field: "quantity", value: 800 },
        { code: "COLUMN_DIFFERS", heading: "Ville", value: "Douala" },
      ],
    });
    show(stock(), { rows: [noted] });
    const text = await screen.findAllByText(/your file says/);
    expect(text[0]!.textContent!.replace(/\s/g, " ")).toBe("Value: your file says 9 000 FCFA. Quantity: ROUTIQ keeps 800. But the Ville column, not imported, says “Douala”");
  });

  it("says why stock cannot be a fraction, in the words of stock", async () => {
    resetSearch({ step: "rows" });
    show(stock(), { rows: [row({ state: "TO_FIX", issues: [{ field: "quantity", code: "NOT_WHOLE" }] })] });
    expect((await screen.findAllByText(/ROUTIQ counts stock in whole units/)).length).toBeGreaterThan(0);
  });

  it("never lets a worked-out value be typed", async () => {
    resetSearch({ step: "rows" });
    const [first, ...others] = stock().sheets;
    const withValue = { ...first!, columns: [...first!.columns, { index: 2, heading: "Valeur", field: "value", sure: true, examples: ["5 000"] }] };
    show(stock({ sheets: [withValue, ...others] }), { rows: [row({ state: "TO_FIX", issues: [{ field: "unit", code: "REQUIRED" }] })] });
    await userEvent.click(await screen.findByText("7 (Magasin Yaoundé)"));
    expect(await screen.findByLabelText("Quantity")).toBeTruthy();
    expect(screen.queryByLabelText("Value")).toBeNull();
  });

  it("offers the branch a sheet is named after, and chooses it only when asked", async () => {
    resetSearch({ step: "questions" });
    const options = [{ code: "DLA", labelFr: "Douala", labelEn: "Douala" }, { code: "YDE", labelFr: "Yaoundé", labelEn: "Yaoundé" }];
    show(stock({ questions: [{ code: "branch.0", type: "choice", options, suggestion: "DLA", heading: "Magasin Douala", rows: 11 }] }));
    expect(await screen.findByText("Which branch does the stock in “Magasin Douala” belong to?")).toBeTruthy();
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    await userEvent.click(button("Use Douala"));
    expect(screen.getByRole("radio", { checked: true }).closest("label")!.textContent).toContain("Douala");
  });

  it("says on which day the stock enters, and that Money stays as it is", async () => {
    resetSearch({ step: "check" });
    show(stock({ questions: [{ code: "stock-date", type: "date", rows: 15, answer: "2026-11-30" }], counts: { ...openImport().counts, toFix: 0 }, compared: [row()] }));
    expect(await screen.findByText(/^The stock enters on .*2026\. Nothing is recorded in Money/)).toBeTruthy();
    expect(await screen.findByText("1 200")).toBeTruthy();
  });
});

describe("people, km readings and vehicle documents", () => {
  const at = (line: number) => ({ sheet: 0, line });
  const row = (overrides: Partial<ImportRow>) => importRow({ original: {}, values: {}, issues: [], state: "READY", ...overrides });

  it("asks for the branch under each heading of a staff list, and counts who has no job", async () => {
    resetSearch({ step: "questions" });
    const people = openImport({
      kind: "PEOPLE",
      fields: [
        { code: "displayName", type: "text", required: true },
        { code: "defaultRole", type: "choice", choices: [{ code: "DRIVER", labelFr: "Chauffeur", labelEn: "Driver" }] },
      ],
      questions: [{ code: "branch.0.13", type: "choice", options: [{ code: "YDE", labelFr: "Yaoundé", labelEn: "Yaoundé" }], suggestion: "YDE", heading: "AGENCE DE YAOUNDÉ", rows: 5 }],
      totals: [],
      groups: [{ values: { defaultRole: "DRIVER" }, rows: 4 }, { values: { defaultRole: "" }, rows: 1 }],
    });
    show(people);
    expect(await screen.findByText("Which branch do the people in “AGENCE DE YAOUNDÉ” belong to?")).toBeTruthy();
    cleanup();
    resetSearch({ step: "check" });
    show(people);
    expect((await screen.findByText("Not said")).parentElement!.textContent).toBe("Not said1");
    expect(screen.getByText("Driver").parentElement!.textContent).toBe("Driver4");
  });

  it("leaves out of the breakdown what no row says", async () => {
    resetSearch({ step: "check" });
    show(openImport({ kind: "DOCUMENTS", totals: [], questions: [], groups: [{ values: { documentType: "" }, rows: 4 }] }));
    expect(await screen.findByText("Rows to import")).toBeTruthy();
    expect(screen.queryByText("Breakdown")).toBeNull();
  });

  it("says that a reading contradicts another one, and which other row has the same day", async () => {
    resetSearch({ step: "rows" });
    const readings = openImport({ kind: "READINGS", totals: [], questions: [], groups: [], fields: [{ code: "value", type: "distance", required: true }] });
    show(readings, { rows: [row({ state: "TO_FIX", issues: [{ code: "REPEAT_DIFFERS", other: at(4) }], notes: [] })] });
    expect((await screen.findAllByText(/Same vehicle and same day as line 4, with other km/)).length).toBeGreaterThan(0);
    cleanup();
    show(readings, { rows: [row({ state: "TO_FIX", notes: [{ code: "RECORD_SAYS", field: "value", value: 91_000, day: "2026-01-01" }] })] });
    expect((await screen.findAllByText(/ROUTIQ already has a reading of 91 000 km on 1 January 2026 that does not fit with this one/)).length).toBeGreaterThan(0);
  });

  it("says before anything is saved that rows contradict or replace what is there", async () => {
    resetSearch({ step: "check" });
    show(openImport({ kind: "READINGS", totals: [], questions: [], groups: [], differing: 1 }));
    expect(await screen.findByText(/^1 reading contradicts a reading already in ROUTIQ. If you import without correcting, this vehicle's litres per 100 km and cost per km may stay not known./)).toBeTruthy();
    cleanup();
    show(openImport({ kind: "DOCUMENTS", totals: [], questions: [], groups: [], differing: 2 }));
    expect(await screen.findByText("2 rows replace a document already in ROUTIQ. The old ones stay in the history.")).toBeTruthy();
    cleanup();
    show(openImport({ differing: 2 }));
    expect(await screen.findByText("2 rows do not say the same as ROUTIQ: the remark is in Rows.")).toBeTruthy();
  });

  it("names a column by the document the company gave it for", async () => {
    resetSearch({ step: "rows" });
    const papers = openImport({
      kind: "DOCUMENTS",
      totals: [],
      questions: [],
      groups: [],
      fields: [{ code: "expiresAt.INSURANCE", type: "date", label: { labelFr: "Assurance (valable jusqu'au)", labelEn: "Insurance (valid until)" } }],
    });
    show(papers, { rows: [row({ state: "TO_FIX", notes: [{ code: "RECORD_SAYS", field: "expiresAt.INSURANCE", value: "2026-12-31" }] })] });
    expect((await screen.findAllByText(/^Insurance \(valid until\): replaces the document in ROUTIQ, which expires on /)).length).toBeGreaterThan(0);
    cleanup();
    show(papers, { rows: [row({ state: "TO_FIX", notes: [{ code: "RECORD_SAYS", field: "expiresAt.INSURANCE" }] })] });
    expect((await screen.findAllByText("Insurance (valid until): replaces the document in ROUTIQ, which has no expiry date")).length).toBeGreaterThan(0);
  });

  it("names the person already in ROUTIQ who has the same name", async () => {
    resetSearch({ step: "rows" });
    const people = openImport({ kind: "PEOPLE", totals: [], questions: [], groups: [], fields: [{ code: "displayName", type: "text", required: true }] });
    show(people, { rows: [row({ state: "TO_FIX", notes: [{ code: "RECORD_SAYS", field: "displayName", value: "Zéphyrin Baobab" }] })] });
    expect((await screen.findAllByText(/^ROUTIQ already has someone called Zéphyrin Baobab in this branch/)).length).toBeGreaterThan(0);
  });
});
