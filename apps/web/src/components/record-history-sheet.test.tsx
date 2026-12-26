// @vitest-environment jsdom
import {
  HISTORY_CODE_SETS,
  HISTORY_ENTITY_TYPES,
  HISTORY_FIELD_SHAPES,
  type HistoryCodeSet,
  type HistoryDiffChange,
  type HistoryFieldShape,
  type HistoryItem,
  type HistoryPerson,
} from "@routiq/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { i18n } from "../i18n/index.js";
import { localDayKey } from "@/lib/format.js";
import { openSelect } from "@/test-select.js";
import type { RecordHistorySheetProps } from "./record-history-sheet.js";

const ENTITY_ID = "00000000-0000-4000-8000-000000000010";
const SECOND_EVENT_ID = "00000000-0000-4000-8000-000000000022";
const THIRD_EVENT_ID = "00000000-0000-4000-8000-000000000023";

const mocks = vi.hoisted(() => ({
  useHistory: vi.fn(),
  fetchNextPage: vi.fn(),
}));

vi.mock("../history/useHistory.js", () => ({
  useHistory: mocks.useHistory,
}));

const { LatestHistory, RecordHistorySheet } = await import("./record-history-sheet.js");

function event(overrides: Partial<HistoryItem> = {}): HistoryItem {
  const occurredAt = overrides.occurredAt ?? "2026-07-29T14:05:00.000Z";
  return {
    eventId: "00000000-0000-4000-8000-000000000021",
    eventType: "activity.closed",
    occurredAt,
    happenedOn: localDayKey(occurredAt),
    happenedAt: occurredAt,
    recordedOn: null,
    actor: {
      principalId: "00000000-0000-4000-8000-000000000002",
      displayName: "Amadou Bello",
      scope: "WORKSPACE",
    },
    command: {
      id: "00000000-0000-4000-8000-000000000031",
      name: "close-activity",
      version: "1",
      origin: "HUMAN_UI",
      clientOccurredAt: null,
    },
    changedFields: ["status", "rowVersion"],
    shownFields: ["status"],
    kind: "TRIPS",
    origin: "HUMAN_UI",
    subject: { entityType: "activity", id: ENTITY_ID, number: null },
    amountMinor: null,
    currency: null,
    params: {},
    note: null,
    noteCode: null,
    changes: [],
    files: [],
    ...overrides,
  };
}

function stubHistory(
  items: HistoryItem[],
  { hasNextPage = false, people = [] }: { hasNextPage?: boolean; people?: HistoryPerson[] } = {},
) {
  mocks.useHistory.mockReturnValue({
    data: { pages: [{ items, nextCursor: hasNextPage ? "page-2" : null, people }] },
    isPending: false,
    isError: false,
    hasNextPage,
    isFetchingNextPage: false,
    fetchNextPage: mocks.fetchNextPage,
    refetch: vi.fn(),
  });
}

function renderSheet(props: Partial<RecordHistorySheetProps> = {}) {
  return render(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(RecordHistorySheet, {
        entityType: "activity",
        entityId: ENTITY_ID,
        ...props,
      }),
    ),
  );
}

async function openSheet() {
  renderSheet();
  await userEvent.click(screen.getByRole("button", { name: "History" }));
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

beforeEach(() => {
  vi.clearAllMocks();
  stubHistory([event()]);
});

afterEach(() => {
  cleanup();
});

const lines = () => screen.getAllByTestId("history-line");
const flat = (text: string | null | undefined) => (text ?? "").replace(/\s/g, " ");

describe("record history sheet", () => {
  it("asks for nothing until it is opened", async () => {
    renderSheet();
    expect(mocks.useHistory).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "History" }));
    expect(mocks.useHistory).toHaveBeenCalled();
  });

  it("asks for the linked records of a repair, a problem and a trip, and of nothing else", async () => {
    await openSheet();
    expect(mocks.useHistory).toHaveBeenLastCalledWith("activity", ENTITY_ID, { story: true });

    cleanup();
    renderSheet({ entityType: "supplier" });
    await userEvent.click(screen.getByRole("button", { name: "History" }));
    expect(mocks.useHistory).toHaveBeenLastCalledWith("supplier", ENTITY_ID, { story: false });
  });

  it("opens from a row's menu without a button of its own, and tells its host when it closes", async () => {
    const onClose = vi.fn();
    renderSheet({ onClose });
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
    expect(lines()).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("says who did what and when in one sentence", async () => {
    await openSheet();
    const line = lines()[0]!;
    expect(line.textContent).toContain("Amadou Bello closed the activity");
    expect(line.querySelector("time")?.getAttribute("dateTime")).toBe("2026-07-29T14:05:00.000Z");
  });

  it("tells an event it does not know honestly, never by its code (#308)", async () => {
    stubHistory([event({ eventType: "widget.frobnicated" })]);
    await openSheet();
    expect(lines()[0]!.textContent).toContain("Amadou Bello made another change");
    expect(document.body.textContent).not.toContain("frobnicated");
  });

  it("names ROUTIQ as the author of a platform event", async () => {
    stubHistory([
      event({ eventType: "module.enabled", actor: { principalId: null, displayName: null, scope: "PLATFORM" } }),
    ]);
    await openSheet();
    expect(lines()[0]!.textContent).toContain("ROUTIQ turned the module on");
  });

  it("stamps the origin only when it is not the plain web app", async () => {
    await openSheet();
    expect(screen.queryByText("Offline")).toBeNull();

    cleanup();
    stubHistory([event({ origin: "OFFLINE_SYNC" })]);
    await openSheet();
    expect(screen.getByText("Offline")).toBeTruthy();
  });

  it("shows the person's own words for a reason they typed, and words for a listed one (#426)", async () => {
    stubHistory([
      event({ eventType: "activity.reopened", note: "Kilométrage saisi à l'envers" }),
      event({ eventId: SECOND_EVENT_ID, eventType: "financial_entry.reversed", noteCode: "WRONG_DETAILS" }),
      event({ eventId: THIRD_EVENT_ID, eventType: "financial_entry.reversed", note: "Carte remboursée", noteCode: "OTHER" }),
    ]);
    await openSheet();
    const [typed, listed, other] = lines();
    expect(typed!.textContent).toContain("Kilométrage saisi à l'envers");
    expect(listed!.textContent).toContain("Wrong details, to record again");
    expect(listed!.textContent).not.toContain("WRONG_DETAILS");
    expect(other!.textContent).toContain("Carte remboursée");
    expect(other!.textContent).not.toContain("Other");
  });

  it("names a linked record once, and never the record the history belongs to", async () => {
    const entry = { entityType: "financial_entry" as const, id: SECOND_EVENT_ID, number: "DLA-2026-00010" };
    stubHistory([
      event({ subject: { entityType: "activity", id: ENTITY_ID, number: "DLA-2026-00004" } }),
      event({ eventId: SECOND_EVENT_ID, eventType: "financial_entry.posted", subject: entry }),
      event({ eventId: THIRD_EVENT_ID, eventType: "financial_entry.submitted", subject: entry }),
    ]);
    await openSheet();
    expect(screen.getAllByText("DLA-2026-00010")).toHaveLength(1);
    expect(screen.queryByText("DLA-2026-00004")).toBeNull();
  });

  it("walks the keyset with load more, and offers none on the last page", async () => {
    await openSheet();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();

    cleanup();
    stubHistory([event()], { hasNextPage: true });
    await openSheet();
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(mocks.fetchNextPage).toHaveBeenCalledTimes(1);
  });

  it("says a record without a history has none", async () => {
    stubHistory([]);
    await openSheet();
    expect(screen.getByText("No history")).toBeTruthy();
  });
});

describe("record history filters", () => {
  const people = [{ principalId: "00000000-0000-4000-8000-000000000002", displayName: "Amadou Bello" }];
  const many = Array.from({ length: 11 }, (_, index) =>
    event({ eventId: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}` }),
  );

  it("stay away from a history short enough to read whole", async () => {
    stubHistory([event()], { people });
    await openSheet();
    expect(screen.queryByRole("combobox", { name: "Person" })).toBeNull();
  });

  it("narrow a long one by person, and say so when nothing matches", async () => {
    stubHistory(many, { people });
    await openSheet();
    stubHistory([], { people });
    await openSelect(userEvent.setup(), screen.getByRole("combobox", { name: "Person" }));
    await userEvent.click(await screen.findByRole("option", { name: "Amadou Bello" }));

    expect(mocks.useHistory).toHaveBeenLastCalledWith(
      "activity",
      ENTITY_ID,
      expect.objectContaining({ person: people[0]!.principalId }),
    );
    expect(screen.getByText("Nothing matches these filters.")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Person" })).toBeTruthy();
  });
});

describe("the latest lines on a record's page", () => {
  it("asks for three and leads to the whole history", async () => {
    const onShowAll = vi.fn();
    render(createElement(LatestHistory, { entityType: "activity", entityId: ENTITY_ID, onShowAll }));
    expect(mocks.useHistory).toHaveBeenLastCalledWith("activity", ENTITY_ID, { story: true, limit: 3 });
    expect(screen.queryByRole("heading", { level: 3, name: /2026/ })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "All history" }));
    expect(onShowAll).toHaveBeenCalledTimes(1);
  });
});

describe("money in a record's history", () => {
  const paid = (params: HistoryItem["params"], overrides: Partial<HistoryItem> = {}) =>
    event({
      eventType: "payment.recorded",
      kind: "MONEY",
      subject: { entityType: "payment", id: SECOND_EVENT_ID, number: null },
      currency: "XAF",
      params: { paymentDirection: "OUT", paidBy: "PERSON", partyName: "Hervé", ...params },
      ...overrides,
    });

  it("tells each payment with who, how much and what is left after it", async () => {
    stubHistory([
      paid({ leftMinor: 0 }, { amountMinor: 15_000 }),
      paid({ leftMinor: 15_000 }, { eventId: SECOND_EVENT_ID, amountMinor: 20_000 }),
      paid({ paymentDirection: "IN", leftMinor: 0 }, { eventId: THIRD_EVENT_ID, amountMinor: 5_000 }),
    ]);
    await openSheet();
    expect(lines().map((line) => flat(line.textContent))).toEqual([
      expect.stringContaining("Amadou Bello gave Hervé 15 000 FCFA, nothing left"),
      expect.stringContaining("Amadou Bello gave Hervé 20 000 FCFA, 15 000 FCFA left"),
      expect.stringContaining("Amadou Bello received 5 000 FCFA from Hervé, nothing left"),
    ]);
  });

  it.each([
    ["the person themselves", { paidBy: "PERSON", payerName: "Amadou Bello" }, ", paid with their own money"],
    ["somebody else", { paidBy: "PERSON", payerName: "Hervé" }, ", paid by Hervé"],
    ["the cash desk", { paidBy: "CASH_DESK", payerName: null }, ", paid by the cash desk"],
    ["nobody yet", { paidBy: "NOT_PAID", payerName: "Garage Akwa" }, ", to pay to Garage Akwa"],
  ])("says who paid an expense: %s", async (_, payer, words) => {
    stubHistory([
      event({
        eventType: "financial_entry.posted",
        subject: { entityType: "financial_entry", id: ENTITY_ID, number: null },
        amountMinor: 35_000,
        currency: "XAF",
        params: { direction: "EXPENSE", categoryLabelFr: "Réparations", categoryLabelEn: "Repairs", ...payer },
      }),
    ]);
    await openSheet();
    expect(flat(lines()[0]!.textContent)).toContain(`Amadou Bello recorded an expense of 35 000 FCFA for repairs${words}`);
  });

  it("says what a request still waits for, and only while it does", async () => {
    const asked = (status: string, eventId: string) =>
      event({
        eventId,
        eventType: "financial_entry.submitted",
        subject: { entityType: "financial_entry", id: eventId, number: null },
        amountMinor: 450_000,
        currency: "XAF",
        params: { direction: "EXPENSE", status },
      });
    stubHistory([asked("SUBMITTED", SECOND_EVENT_ID), asked("REJECTED", THIRD_EVENT_ID)]);
    await openSheet();
    expect(lines().map((line) => /to approve/.test(line.textContent ?? ""))).toEqual([true, false]);
  });
});

describe("record history days", () => {
  const days = () => within(screen.getByRole("dialog")).getAllByRole("heading", { level: 3 }).map((day) => day.textContent);

  it("puts each calendar day under its own heading, one for a run of the same day", async () => {
    stubHistory([
      event({ occurredAt: new Date().toISOString() }),
      event({ eventId: SECOND_EVENT_ID, occurredAt: "2026-01-15T12:00:00.000Z" }),
      event({ eventId: THIRD_EVENT_ID, occurredAt: "2026-01-15T10:00:00.000Z" }),
    ]);
    await openSheet();
    expect(days()).toEqual(["Today", expect.stringMatching(/^15 January 2026$/)]);
  });

  it("names yesterday rather than dating it", async () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    stubHistory([event({ occurredAt: yesterday.toISOString() })]);
    await openSheet();
    expect(days()).toEqual(["Yesterday"]);
  });
});

describe("what a line changed", () => {
  async function changed(changes: HistoryDiffChange[], currency: string | null = "XAF"): Promise<string[]> {
    stubHistory([event({ changes, currency })]);
    await openSheet();
    return within(lines()[0]!).getAllByRole("listitem").map((item) => flat(item.textContent));
  }

  it("strikes the old value through, then gives the new one", async () => {
    await changed([{ field: "description", kind: "VALUE", before: "Vidange", after: "Vidange et filtres" }]);
    const change = within(lines()[0]!).getByRole("listitem");
    expect(change.querySelector("del")?.textContent).toBe("Vidange");
    // A screen reader hears the old value as words, since it skips the strike.
    expect(change.textContent).toContain("before: Vidange");
    expect(change.lastElementChild?.textContent).toBe("Vidange et filtres");
  });

  it("strikes nothing when a fact was first given", async () => {
    await changed([{ field: "customerName", kind: "VALUE", before: null, after: "Brasseries" }]);
    expect(document.querySelector("del")).toBeNull();
    expect(lines()[0]!.textContent).toContain("customer: Brasseries");
  });

  it("says a value was emptied rather than showing nothing", async () => {
    expect(await changed([{ field: "customerName", kind: "VALUE", before: "Brasseries", after: null }])).toEqual([
      expect.stringMatching(/none$/),
    ]);
  });

  it("words a status with the badge's label, never the code (#110)", async () => {
    const [status] = await changed([
      { field: "status", kind: "CODE", codeSet: "workOrderStatus", before: "APPROVED", after: "COMPLETED" },
    ]);
    expect(status).toContain(i18n.t("maintenance.workOrders.status.APPROVED"));
    expect(status).toContain(i18n.t("maintenance.workOrders.status.COMPLETED"));
    expect(status).not.toMatch(/APPROVED|COMPLETED/);
  });

  it("shows names, and an entry's lines as a count with their total (#119)", async () => {
    const shown = await changed([
      { field: "categoryId", kind: "NAME", before: null, after: { fr: "Carburant", en: "Fuel" } },
      { field: "postings", kind: "LINES", before: { count: 1, totalMinor: 30_000 }, after: { count: 2, totalMinor: 45_000 } },
    ]);
    expect(shown[0]).toContain("Fuel");
    expect(shown[1]).toContain("1 line, 30 000 FCFA");
    expect(shown[1]).toContain("2 lines, 45 000 FCFA");
  });

  it("counts the lines without a total when the reader may not see money", async () => {
    const [split] = await changed([{ field: "postings", kind: "LINES", before: null, after: { count: 3, totalMinor: null } }], null);
    expect(split).toMatch(/3 lines$/);
  });

  it("prints money in whole francs and leaves other numbers alone", async () => {
    const shown = await changed([
      { field: "amountMinor", kind: "MONEY", before: null, after: 125_000 },
      { field: "value", kind: "VALUE", before: null, after: 411_125 },
    ]);
    expect(shown[0]).toMatch(/125 000 FCFA$/);
    expect(shown[1]).toMatch(/411125$/);
  });

  it("says a change it cannot show is not available, and names a field it does not know in words", async () => {
    const shown = await changed([
      { field: "crew", kind: "UNAVAILABLE" },
      { field: "sprocketTension", kind: "VALUE", before: 1, after: 2 },
    ]);
    expect(shown[0]).toMatch(/Not available$/);
    expect(shown[1]).toMatch(/^another detail:/);
  });
});

/**
 * The guard for #110 and #119: every field the history can show, in every
 * shape the read sends, must reach the screen as words. A uuid, a bare enum
 * code or a JSON dump anywhere in the change list fails it.
 */
describe("record history sheet shows no raw values", () => {
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  const ENUM_CODE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|^[A-Z]{4,}$/;
  const JSONISH = /^[[{]|[{}"]/;
  /** An i18n key printed because its label is missing. */
  const MISSING_KEY = /^[a-z][\w-]*(?:\.[\w-]+)+$/;

  function rawValues(): string[] {
    return [...document.querySelectorAll("[data-testid=history-line] li")].flatMap((change) => [
      ...change.querySelectorAll("del, span.text-foreground"),
    ])
      .map((span) => span.textContent ?? "")
      .filter(
        (text) =>
          UUID.test(text) || ENUM_CODE.test(text) || JSONISH.test(text) || MISSING_KEY.test(text),
      );
  }

  const name = { fr: "Douala", en: "Douala" };

  function sample(field: string, shape: HistoryFieldShape, entityType: string): HistoryDiffChange[] {
    if (shape === "HIDDEN") return [];
    if (shape === "VALUE") return [{ field, kind: "VALUE", before: null, after: "Texte saisi" }];
    if (shape === "MONEY") return [{ field, kind: "MONEY", before: null, after: 45_000 }];
    if (shape === "COUNT") return [{ field, kind: "COUNT", before: 1, after: 2 }];
    if (shape === "LINES") return [{ field, kind: "LINES", before: null, after: { count: 2, totalMinor: 45_000 } }];
    if (shape === "CREW" || shape === "SEGMENT_ASSETS") return [{ field, kind: "NAMES", before: [], after: [name] }];
    if (shape === "BRANCH_SCOPE") return [{ field, kind: "NAMES", before: null, after: [name] }];
    if (shape === "INLINE_NAMES") return [{ field, kind: "NAMES", before: null, after: [name] }];
    if ("name" in shape) return [{ field, kind: "NAME", before: null, after: name }];
    const codeSet: HistoryCodeSet = "code" in shape ? shape.code : shape.codes;
    const codes = [...HISTORY_CODE_SETS[codeSet]];
    if ("codes" in shape) return [{ field, kind: "CODES", codeSet, before: [], after: codes }];
    // Every code of the set, one row each, so no label goes unchecked.
    return codes.map((code) => ({ field: `${entityType}.${field}.${code}`, kind: "CODE", codeSet, before: null, after: code }));
  }

  it.each(HISTORY_ENTITY_TYPES.filter((entityType) => Object.keys(HISTORY_FIELD_SHAPES[entityType]).length > 0))(
    "words every %s field",
    async (entityType) => {
      const shapes: Record<string, HistoryFieldShape> = HISTORY_FIELD_SHAPES[entityType];
      const changes = Object.entries(shapes).flatMap(([field, shape]) => sample(field, shape, entityType));
      stubHistory([event({ changes })]);
      await openSheet();

      expect(document.querySelectorAll("[data-testid=history-line] li").length).toBe(changes.length);
      expect(rawValues()).toEqual([]);
    },
  );

  it("catches the raw values the sheet used to print", async () => {
    // What develop rendered for #110 and #119, fed straight in: proves the
    // detector above is not blind.
    stubHistory([event({ changes: [
      { field: "status", kind: "VALUE", before: null, after: "INVOICE_PENDING" },
      { field: "direction", kind: "VALUE", before: null, after: "EXPENSE" },
      { field: "categoryId", kind: "VALUE", before: null, after: "99a0d46a-708a-4c8a-b41c-c5248619cfc0" },
      { field: "postings", kind: "VALUE", before: null, after: '[{"lineNo":1}]' },
      { field: "kind", kind: "CODE", codeSet: "costOutcome", before: null, after: "NOT_A_CODE" },
    ] })]);
    await openSheet();

    expect(rawValues()).toHaveLength(5);
  });
});
