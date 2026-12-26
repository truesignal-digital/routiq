// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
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

function show(record: ImportResponse | undefined, { rows = [], role = "DIRECTOR" }: { rows?: ImportRow[]; role?: Role } = {}) {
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
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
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
    expect(screen.queryByText("ROUTIQ found no place for this column.")).toBeNull();
  });

  it("opens on the columns while one is a guess, and marks only the guess", async () => {
    show(openImport());
    expect(await screen.findByText("1 column to check")).toBeTruthy();
    expect(screen.getAllByText("ROUTIQ suggests this. Is it right?")).toHaveLength(1);
    expect(screen.getByText("ROUTIQ found no place for this column.")).toBeTruthy();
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
    const about = [1, 2, 3, 4, 5].map((line) => ({ line, words: `CE ${line} AC, Camion` }));
    show(openImport({ questions: [{ code: "hidden-rows", type: "choice", options: [{ code: "INCLUDE" }, { code: "LEAVE_OUT" }], rows: 7, about }] }));
    expect(await screen.findByText("Line 1: CE 1 AC, Camion")).toBeTruthy();
    expect(screen.getByText("and 2 more rows")).toBeTruthy();
    expect(screen.queryByText("Applies to 7 rows.")).toBeNull();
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
        problems: [{ field: "assetClass", code: "UNKNOWN_CHOICE", words: "camion benne", rows: 6, lines: [8, 11, 14, 17, 21, 30] }],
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
});

describe("check", () => {
  beforeEach(() => resetSearch({ step: "check" }));

  it("walks from the total written in the file to the total that will be saved", async () => {
    show(settled());
    const card = (await screen.findByText("Price paid: from your total to ours")).closest<HTMLElement>("[data-total]")!;
    const amounts = [...card.querySelectorAll("dd")].map((amount) => Number(amount.textContent!.replace(/[^\d−]/g, "").replace("−", "-")));
    expect(amounts).toEqual([60_000_000, 10_000_000, 70_000_000, -28_500_000, 41_500_000]);
    expect(within(card).getByText("Line 8")).toBeTruthy();
    expect(within(card).getByText("Amounts that total does not count")).toBeTruthy();
  });

  it("says when the gap is made of amounts typed as text", async () => {
    show(settled({ totals: [{ ...openImport().totals[0]!, asText: 2 }] }));
    expect(await screen.findByText("2 amounts typed as text, which Excel did not add")).toBeTruthy();
  });

  it("names the columns that stay behind", async () => {
    show(settled());
    expect(await screen.findByText("1 column of your file is not imported: Chauffeur.")).toBeTruthy();
  });

  it("compares the corrected lines first", async () => {
    const ready = (line: number, corrected = {}) => importRow({ id: `r${line}`, line, state: "READY", issues: [], corrected });
    show(settled(), { rows: [ready(5), ready(6), ready(7), ready(20, { assetClass: "TRUCK" })] });
    await screen.findByText("Compare a few rows with your file");
    expect(screen.getAllByRole("table").map((table) => table.getAttribute("aria-label"))).toEqual(["Line 20", "Line 5", "Line 6"]);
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
    expect(screen.getByText("1 row of this file is not imported.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Continue the import" })).toBeTruthy();
  });

  it("says once that it stopped, and what is saved so far", async () => {
    show(settled({ status: "CONFIRMED", counts: { ...openImport().counts, ready: 1, saved: 1 }, run: { state: "STOPPED", total: 2, done: 1, refused: 0 } } as Partial<ImportResponse>));
    expect(await screen.findAllByText("The import stopped")).toHaveLength(1);
    expect(screen.getAllByText("1 of 2 rows are handled. Nothing is lost.")).toHaveLength(1);
    expect(screen.getByText("Saved so far")).toBeTruthy();
  });

  it("never calls it the same when the amounts differ", async () => {
    show(finished(13_000_000));
    await screen.findByText("Import finished");
    expect(screen.queryByText("What ROUTIQ saved is what you confirmed.")).toBeNull();
    expect(screen.getByText(i18n.t("imports.result.differ"))).toBeTruthy();
  });
});
