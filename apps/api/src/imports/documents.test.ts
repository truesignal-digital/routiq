import { addOrRenewDocumentCommand } from "@routiq/contracts";
import { describe, expect, it } from "vitest";
import { documentKind, TYPE_NAMES, type DocumentRefs } from "./documents.js";
import { runSample, type SampleSetup } from "./samples/run.js";

const LIST = "12-papiers-liste.csv";
const BY_VEHICLE = "13-papiers-par-vehicule.csv";
const RECORD = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const COPY = { "fill-down.0.0": "COPY", "fill-down.0.1": "LEAVE_EMPTY" };
const ids: Record<string, string> = {
  "LT 318 EF": "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
  "CE 204 AB": "3f2504e0-4f89-41d3-9a0c-0305e82c3302",
  "LT 441 GH": "3f2504e0-4f89-41d3-9a0c-0305e82c3303",
  "OU 117 BC": "3f2504e0-4f89-41d3-9a0c-0305e82c3304",
};
const fleet = Object.entries(ids).map(([plate, id]) => ({ id, assetCode: `V-${plate}`, plate, gone: false }));
const types = [
  { code: "INSURANCE", labelFr: "Assurance", labelEn: "Insurance" },
  { code: "PERMIT", labelFr: "Permis", labelEn: "Permit" },
  { code: "VISITE_TECHNIQUE", labelFr: "Visite technique", labelEn: "Roadworthiness test" },
  { code: "CARTE_GRISE", labelFr: "Carte grise", labelEn: "Vehicle registration" },
].map((type) => ({ ...type, names: TYPE_NAMES[type.code] ?? [] }));

type Saved = DocumentRefs["papers"][number];
const saved = (values: Partial<Saved>): Saved => ({ id: "a", vehicleId: ids["LT 318 EF"] ?? "", type: "INSURANCE", number: null, expiresAt: null, replaces: null, ...values });
const run = (name: string, { papers = [], ...setup }: SampleSetup & { papers?: Saved[] } = {}) => runSample(documentKind, { fleet, types, papers }, name, setup);

describe("a list with one paper on each line", () => {
  it("reads the papers under the vehicle they belong to once the person agrees", () => {
    expect(run(LIST).line(5)?.issues).toEqual([{ field: "vehicle", code: "REQUIRED" }]);
    const { counts, line } = run(LIST, { answers: COPY });
    expect(counts).toMatchObject({ total: 12, ready: 7, toFix: 5 });
    expect(line(6)?.values).toEqual({ vehicle: "LT 318 EF", documentType: "CARTE_GRISE", documentNumber: "CG-88120", issuedAt: "2019-06-12" });
  });

  it("names what is wrong with each of the others", () => {
    const { line } = run(LIST, { answers: COPY });
    expect([10, 11, 12, 13, 15].map((at) => line(at)?.issues)).toEqual([
      [{ code: "REPEAT_DIFFERS", other: { sheet: 0, line: 9 } }],
      [{ field: "documentType", code: "UNKNOWN_CHOICE" }],
      [{ field: "expiresAt", code: "BEFORE_ISSUE" }],
      [{ field: "vehicle", code: "UNKNOWN_VEHICLE" }],
      [{ field: "documentType", code: "REQUIRED" }],
    ]);
  });
});

describe("a list with one vehicle on each line", () => {
  it("finds a column for each type of paper, and does not take the insurer for a date", () => {
    const { sheets, questions } = run(BY_VEHICLE);
    expect(sheets[0]?.columns.map((column) => column.field)).toEqual([
      null, "vehicle", null, "expiresAt.INSURANCE", "number.INSURANCE", "expiresAt.VISITE_TECHNIQUE", "expiresAt.PERMIT", "number.CARTE_GRISE", null,
    ]);
    expect(questions).toEqual([]);
  });

  it("plans each paper of a vehicle by itself, with an id that stays the same", () => {
    const { line, context } = run(BY_VEHICLE);
    const plan = () => documentKind.plan(line(2)?.values ?? {}, RECORD, context);
    expect(plan().map(({ payload }) => payload)).toMatchObject([
      { documentTypeCode: "INSURANCE", documentNumber: "AS-2026-0118", expiresAt: "2027-01-31" },
      { documentTypeCode: "VISITE_TECHNIQUE", expiresAt: "2027-03-14" },
      { documentTypeCode: "PERMIT", expiresAt: "2027-06-30" },
      { documentTypeCode: "CARTE_GRISE", documentNumber: "CG-88120" },
    ]);
    expect(plan()).toEqual(plan());
    expect(new Set(plan().map(({ payload }) => payload["documentId"])).size).toBe(4);
    for (const { payload } of plan()) expect(addOrRenewDocumentCommand.shape.payload.safeParse(payload).success).toBe(true);
  });

  it("takes a paper named twice on one line for one paper, and asks when the two do not agree", () => {
    const { context } = run(BY_VEHICLE);
    const matched = new Set(["vehicle", "documentType", "documentNumber", "expiresAt", "expiresAt.INSURANCE", "number.INSURANCE"]);
    const judge = (values: Record<string, string>) =>
      documentKind.complete!({ vehicle: "LT 318 EF", documentType: "INSURANCE", ...values }, { ...context, matched }, { sheet: { position: 0 }, unread: new Set<string>() } as never);
    const agreed = judge({ documentNumber: "AS 7", "number.INSURANCE": "as-7", "expiresAt.INSURANCE": "2027-01-31" });
    expect(agreed.issues).toEqual([]);
    expect(documentKind.plan(agreed.values, RECORD, context).map(({ payload }) => payload)).toMatchObject([
      { documentTypeCode: "INSURANCE", documentNumber: "AS 7", expiresAt: "2027-01-31" },
    ]);
    expect(judge({ expiresAt: "2026-12-31", "expiresAt.INSURANCE": "2027-01-31" }).issues).toEqual([{ field: "expiresAt.INSURANCE", code: "NAMED_TWICE" }]);
  });

  it("says when a date cannot be read, and when a vehicle has no paper at all", () => {
    const { line } = run(BY_VEHICLE);
    expect(line(4)?.issues).toEqual([{ field: "expiresAt.VISITE_TECHNIQUE", code: "UNREADABLE" }]);
    expect(line(5)?.issues).toEqual([{ code: "NO_PAPER" }]);
  });

  it("adds only the papers ROUTIQ does not have", () => {
    const papers = [saved({ number: "as-2026-0118", expiresAt: "2027-01-31" }), saved({ id: "b", type: "PERMIT", expiresAt: "2027-06-30" })];
    const { line, context } = run(BY_VEHICLE, { papers });
    expect(line(2)).toMatchObject({ state: "READY", notes: [] });
    expect(documentKind.plan(line(2)?.values ?? {}, RECORD, context).map(({ payload }) => payload["documentTypeCode"])).toEqual(["VISITE_TECHNIQUE", "CARTE_GRISE"]);
    expect(documentKind.groupsOf?.(line(2)?.values ?? {}, context.refs)).toEqual([{ documentType: "VISITE_TECHNIQUE" }, { documentType: "CARTE_GRISE" }]);
  });
});

describe("a paper ROUTIQ already has", () => {
  const first = (paper: Partial<Saved>) => run(LIST, { answers: COPY, papers: [saved(paper)] });

  it("is not added again", () => {
    expect(first({ number: "AS-2026-0118", expiresAt: "2027-01-31" }).line(4)).toMatchObject({ state: "EXISTING", existingId: "a" });
  });

  it("is replaced by a later one, even under the same number, and the person is told", () => {
    const { line, context } = first({ number: "AS-2026-0118", expiresAt: "2026-01-31" });
    expect(line(4)).toMatchObject({ state: "READY", notes: [{ code: "RECORD_SAYS", field: "expiresAt", value: "2026-01-31" }] });
    expect(documentKind.plan(line(4)?.values ?? {}, RECORD, context)[0]?.payload).toMatchObject({ supersedesDocumentId: "a" });
  });

  it("is never replaced by an older one", () => {
    expect(first({ expiresAt: "2028-01-31" }).line(4)?.issues).toEqual([{ field: "expiresAt", code: "OLDER_THAN_RECORD" }]);
  });

  it("is replaced with a word to the person when it has no expiry date itself", () => {
    const { line, context } = first({ number: "AS-2025-0001" });
    expect(line(4)).toMatchObject({ state: "READY", notes: [{ code: "RECORD_SAYS", field: "expiresAt" }] });
    expect(line(4)?.notes[0]).not.toHaveProperty("value");
    expect(documentKind.plan(line(4)?.values ?? {}, RECORD, context)[0]?.payload).toMatchObject({ supersedesDocumentId: "a" });
  });

  it.each([null, "2026-01-31"])("is told apart by the number of a registration card, which never expires (%s in ROUTIQ)", (expiresAt) => {
    const { line, context } = first({ type: "CARTE_GRISE", number: "CG-11111", expiresAt });
    expect(line(6)).toMatchObject({ state: "READY", notes: [expiresAt === null ? { field: "documentNumber" } : { field: "expiresAt", value: expiresAt }] });
    expect(documentKind.plan(line(6)?.values ?? {}, RECORD, context)[0]?.payload).toMatchObject({ supersedesDocumentId: "a" });
  });

  const typed = (values: Record<string, string>, paper: Partial<Saved>) =>
    documentKind.existing({ vehicle: "LT 318 EF", documentType: "INSURANCE", ...values }, { fleet, types, papers: [saved(paper)] }, undefined);

  it("is a question when the row has no date to tell them apart", () => {
    expect(typed({ documentNumber: "B" }, { number: "A", expiresAt: "2026-01-31" })).toEqual({ field: "expiresAt", code: "DIFFERS_FROM_RECORD" });
  });

  it("is not contradicted by a row that only names it", () => {
    expect(typed({}, { number: "A", expiresAt: "2026-01-31" })).toEqual({ recordId: "a" });
  });

  it("only counts the last of a chain of renewals", () => {
    const papers = [saved({ id: "old", expiresAt: "2025-01-31" }), saved({ id: "new", expiresAt: "2026-01-31", replaces: "old" })];
    const { line, context } = run(LIST, { answers: COPY, papers });
    expect(documentKind.plan(line(4)?.values ?? {}, RECORD, context)[0]?.payload).toMatchObject({ supersedesDocumentId: "new" });
  });
});
