import type { ActivityDetail } from "@routiq/contracts";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { i18n } from "../i18n/index.js";
import { applyPresetVocabulary } from "../i18n/preset-overlay.js";
import { DOUALA, factsOf, paperIn, rowsOf, tablesOf, totalsOf, wordsOf } from "../test/paper.js";
import { blankTripPaper, tripPaper } from "./trip-paper.js";

type Entry = NonNullable<ActivityDetail["financialEntries"]>[number];

const entry = (over: Partial<Entry>): Entry => ({
  entryId: "00000000-0000-4000-8000-000000000081",
  entryNumber: "FIN-1",
  direction: "EXPENSE",
  categoryCode: "FUEL",
  categoryLabelFr: "Carburant",
  categoryLabelEn: "Fuel",
  amountMinor: 400_000,
  status: "POSTED",
  reversesEntryId: null,
  cancelledBy: null,
  ...over,
});

/** A trip opened from a phone: a number, a branch, and nothing else yet. */
const trip = (over: Partial<ActivityDetail> = {}): ActivityDetail =>
  ({
    id: "00000000-0000-4000-8000-000000000010",
    activityNumber: "DLA-2026-00042",
    activityType: { code: "HAULAGE_JOB", labelFr: "Transport de marchandises", labelEn: "Haulage job" },
    status: "OPEN",
    startedAt: "2026-07-18T06:00:00.000Z",
    endedAt: null,
    customerName: null,
    clientReference: null,
    branchId: DOUALA.id,
    branchCode: "DLA",
    originName: null,
    destinationName: null,
    distanceKm: null,
    templateCode: "TRUCKING",
    description: null,
    plannedStartAt: null,
    plannedEndAt: null,
    segments: [],
    crew: [],
    legs: [],
    readings: [],
    plannedAsset: null,
    plannedDriver: null,
    plannedOriginName: null,
    plannedDestinationName: null,
    cancellation: null,
    priceCurrency: "XAF",
    financialEntries: null,
    ...over,
  }) as ActivityDetail;

const noMoney = { entries: null, totals: false, scope: undefined };

afterEach(() => applyPresetVocabulary(i18n, undefined));
afterAll(() => i18n.changeLanguage("fr-CM"));

describe("tripPaper", () => {
  it("leaves lines for what the road will tell", async () => {
    const paper = tripPaper(trip(), noMoney, await paperIn("fr"));
    expect(paper).toMatchObject({ responsible: null, number: "DLA-2026-00042", branch: "Douala", notice: undefined });
    expect(factsOf(paper)).toMatchObject({ "Date et heure d'arrivée": null, Client: null });
    const [legs, expenses] = tablesOf(paper);
    expect(legs?.blankRows).toBe(3);
    expect(expenses).toMatchObject({ title: "Dépenses de route", rows: [], blankRows: 3 });
  });

  it("prints no amount for a reader who sees no money on trips", async () => {
    expect(wordsOf(tripPaper(trip(), noMoney, await paperIn("fr")))).not.toContain("FCFA");
  });

  it("tells the driver who carries it what to collect, and never the price, the revenue or the result", async () => {
    const entries = [entry({}), entry({ direction: "REVENUE", amountMinor: 900_000 }), entry({ direction: "REVENUE", amountMinor: 80_000, status: "SUBMITTED" })];
    const priced = trip({ status: "CLOSED", agreedPriceMinor: 900_000, amountToCollectMinor: 250_000 });
    const paper = tripPaper(priced, { entries, totals: true, scope: "LEDGER" }, await paperIn("en"));
    expect(factsOf(paper)["To collect on delivery"]).toBe("250 000 FCFA");
    expect(rowsOf(tablesOf(paper).at(-1))).toHaveLength(1);
    expect(totalsOf(tablesOf(paper).at(-1))).toEqual(["Expenses: 400 000 FCFA"]);
    expect(wordsOf(paper)).not.toMatch(/900 000|80 000|500 000|Agreed price|Revenue|Profit|Loss/);
  });

  it("counts only posted expenses, and strikes what was refused", async () => {
    const entries = [entry({}), entry({ status: "SUBMITTED", amountMinor: 30_000 }), entry({ status: "REJECTED", amountMinor: 70_000 })];
    const paper = tripPaper(trip({ status: "CLOSED" }), { entries, totals: true, scope: undefined }, await paperIn("en"));
    const money = tablesOf(paper).at(-1);
    expect(totalsOf(money)[0]).toBe("Expenses: 400 000 FCFA");
    expect(totalsOf(money)[1]).toContain("30 000 FCFA");
    expect(money?.rows[2]?.[2]).toMatchObject({ struck: true });
  });

  it("gives no totals to a reader who sees only part of the money", async () => {
    const paper = tripPaper(trip({ status: "CLOSED" }), { entries: [entry({})], totals: false, scope: "OWN_ENTRIES" }, await paperIn("en"));
    const money = tablesOf(paper).at(-1);
    expect(totalsOf(money)).toEqual([]);
    expect(money?.note).toBeTruthy();
  });

  it("says a cancelled trip did not happen", async () => {
    const paper = tripPaper(
      trip({ status: "CANCELLED", cancellation: { at: "2026-07-17T09:00:00.000Z", note: "Client absent" } as ActivityDetail["cancellation"] }),
      noMoney,
      await paperIn("fr"),
    );
    expect(paper.notice?.title).toContain("ce départ n'a pas eu lieu");
    expect(paper.notice?.detail).toContain("Client absent");
    expect(paper.signatures).toEqual([null, null, null]);
  });

  it("strikes what a cancelled trip was to collect, but not money that was really spent on it", async () => {
    const paper = tripPaper(
      trip({ status: "CANCELLED", amountToCollectMinor: 250_000 }),
      { entries: [entry({})], totals: true, scope: "LEDGER" },
      await paperIn("en"),
    );
    const facts = paper.blocks.flatMap((block) => (block.kind === "facts" ? block.facts : []));
    expect(facts.find((fact) => fact.label === "To collect on delivery")).toMatchObject({ struck: true });
    expect(factsOf(paper)["To collect on delivery"]).toBe("250 000 FCFA");
    const money = tablesOf(paper).at(-1);
    expect(money?.rows[0]?.[2]).toMatchObject({ struck: false });
    expect(rowsOf(money)[0]?.at(-1)).toBe("400 000 FCFA");
    expect(totalsOf(money)).toEqual(["Expenses: 400 000 FCFA"]);
  });
});

describe("blankTripPaper", () => {
  it("follows the company's own words: a haulier's sheet says Camion, everybody else's Véhicule", async () => {
    const plain = Object.keys(factsOf(blankTripPaper(await paperIn("fr"))));
    expect(plain).toContain("Véhicule");
    applyPresetVocabulary(i18n, "TRUCKING");
    const haulier = Object.keys(factsOf(blankTripPaper(await paperIn("fr", { enabledPresets: ["TRUCKING"] }))));
    expect(haulier).toContain("Camion");
    expect(haulier).not.toContain("Véhicule");
  });

  it("has no expenses to fill in when the company does not use Money", async () => {
    const titles = async (enabledModules: Parameters<typeof paperIn>[1]) =>
      tablesOf(blankTripPaper(await paperIn("fr", enabledModules))).map((table) => table.title);
    expect(await titles({})).toContain("Dépenses de route");
    expect(await titles({ enabledModules: ["CORE", "ACTIVITIES"] })).not.toContain("Dépenses de route");
  });
});
