import { registerPersonCommand } from "@routiq/contracts";
import { describe, expect, it } from "vitest";
import type { EvaluatedRowInput } from "./evaluate.js";
import { peopleKind, type PeopleRefs } from "./people.js";
import { runSample, type SampleSetup } from "./samples/run.js";

const DOUALA = { code: "DLA", labelFr: "Douala", labelEn: "Douala" };
const BRANCHES = [DOUALA, { code: "YDE", labelFr: "Yaoundé", labelEn: "Yaoundé" }, { code: "BFS", labelFr: "Bafoussam", labelEn: "Bafoussam" }];
const FILE = "05-personnel.xlsx";
const WORKBOOK = "08-tout-ensemble.xlsx";
const ANSWERS = { "branch.0.4": "DLA", "branch.0.13": "YDE", "branch.0.20": "BFS", "gone-rows": "LEAVE_OUT" };

type Existing = PeopleRefs["existing"][number];
const person = (values: Partial<Existing>): Existing => ({ id: "a", name: "Zéphyrin Baobab", code: null, phone: null, role: null, branch: "DLA", ...values });

const run = (name: string, { existing = [], branches = BRANCHES, ...setup }: SampleSetup & Partial<PeopleRefs> = {}) =>
  runSample(peopleKind, { branches, onlyBranch: branches.length === 1 ? branches[0]?.code : undefined, existing }, name, setup);
/** ROUTIQ has no word for a guard, so the person says which one it is. */
const guards = (row: EvaluatedRowInput) => ([11, 19].includes(row.line) ? { corrections: { defaultRole: "OTHER" } } : {});

describe("a staff list", () => {
  it("finds the 18 people in the three branches its headings name, and leaves out the one who left", () => {
    const { counts, rows, question } = run(FILE, { answers: ANSWERS, change: guards });
    expect(counts).toEqual({ total: 18, ready: 17, toFix: 0, existing: 0, leftOut: 1, saved: 0 });
    const everyone = run(FILE, { answers: { ...ANSWERS, "gone-rows": "INCLUDE" } }).rows;
    const inBranch = (code: string) => everyone.filter((row) => row.values["branch"] === code).length;
    expect([inBranch("DLA"), inBranch("YDE"), inBranch("BFS")]).toEqual([8, 6, 4]);
    expect(rows.filter((row) => row.values["defaultRole"] === "DRIVER")).toHaveLength(9);
    expect(question("branch.0.13")).toMatchObject({ heading: "AGENCE DE YAOUNDÉ", suggestion: "YDE", rows: 5 });
    expect(question("gone-rows")).toMatchObject({ rows: 1, about: [{ line: 16 }] });
  });

  it("waits for a branch it was not told", () => {
    const result = run(FILE, { answers: { "branch.0.4": "DLA", "branch.0.20": "BFS", "gone-rows": "LEAVE_OUT" } });
    expect(result.question("branch.0.13")).not.toHaveProperty("answer");
    expect(result.line(14)?.values).not.toHaveProperty("branch");
  });

  it("asks nothing about the branch in a company that has one", () => {
    const { questions, line } = run(FILE, { branches: [DOUALA] });
    expect(questions.map((question) => question.code)).toEqual(["gone-rows"]);
    expect(line(21)?.values).toMatchObject({ branch: "DLA" });
  });

  it("asks which job a guard has instead of choosing one", () => {
    const { line } = run(FILE, { answers: ANSWERS });
    expect(line(11)).toMatchObject({ state: "TO_FIX", issues: [{ field: "defaultRole", code: "UNKNOWN_CHOICE" }] });
  });

  it("never reads the salaries", () => {
    const { sheets, rows } = run(FILE, { answers: ANSWERS });
    expect(sheets[0]?.columns.find((column) => column.heading === "Salaire")).toMatchObject({ field: null, withheld: true });
    expect(JSON.stringify(rows)).not.toContain("95000");
  });

  it("joins a surname and a first name kept apart, and offers the job the sheet is named after", () => {
    const { counts, line, question } = run(WORKBOOK, { answers: { "branch.2": "DLA", "defaultRole.2": "DRIVER" } });
    expect(counts).toMatchObject({ total: 12, ready: 12 });
    expect(question("defaultRole.2")).toMatchObject({ suggestion: "DRIVER", heading: "Chauffeurs" });
    expect(line(2, 2)?.values).toMatchObject({ displayName: "BAOBAB Zéphyrin", defaultRole: "DRIVER", phone: "600 00 03 00" });
    expect(run(WORKBOOK, { answers: { "branch.2": "DLA", "defaultRole.2": "NOT_SAID" } }).line(2, 2)?.values).not.toHaveProperty("defaultRole");
  });

  it.each([
    ["the same name in the other order", person({ name: "BAOBAB Zephyrin" }), { state: "EXISTING", existingId: "a" }],
    ["the same person in another branch, by the phone", person({ branch: "YDE", phone: "+237600000200" }), { state: "EXISTING", existingId: "a" }],
    ["a namesake in another branch", person({ branch: "YDE" }), { state: "READY" }],
    ["a namesake with another phone", person({ phone: "699 00 00 00" }), { state: "TO_FIX", issues: [{ field: "displayName", code: "SAME_NAME" }] }],
  ])("knows %s", (_what, known, expected) => {
    expect(run(FILE, { answers: ANSWERS, existing: [known] }).line(5)).toMatchObject(expected);
  });

  it("says what ROUTIQ keeps of a person it knows, but not what a branch out of reach wrote", () => {
    const known = person({ branch: "YDE", role: "MECHANIC", phone: "600 00 02 00" });
    const all = run(FILE, { answers: ANSWERS, existing: [known] });
    expect(all.line(5)?.notes).toEqual([
      { code: "RECORD_SAYS", field: "branch", value: "YDE" },
      { code: "RECORD_SAYS", field: "defaultRole", value: "MECHANIC" },
    ]);
    expect(run(FILE, { branches: [DOUALA], existing: [known] }).line(5)).toMatchObject({ state: "EXISTING", notes: [] });
  });

  it("holds a staff number against the person who has it", () => {
    const at = (values: Record<string, string>, existing: Existing) =>
      peopleKind.existing(values, { branches: BRANCHES, onlyBranch: undefined, existing: [existing] }, undefined);
    const typed = { displayName: "BAOBAB Zéphyrin Luc", personCode: "m-12", branch: "DLA" };
    expect(at(typed, person({ code: "M-12" }))).toMatchObject({ recordId: "a" });
    expect(at(typed, person({ code: "M-12", name: "Prisca Zèbre" }))).toEqual({ field: "personCode", code: "TAKEN" });
    expect(at({ displayName: "Zéphyrin Baobab", personCode: "M-13", branch: "DLA" }, person({ code: "M-12" }))).toBeUndefined();
  });

  it("takes a namesake once a staff number says it is someone else, and says so", () => {
    const at = (values: Record<string, string>) =>
      peopleKind.existing({ displayName: "Zéphyrin Baobab", phone: "600 00 02 00", branch: "DLA", ...values }, { branches: BRANCHES, onlyBranch: undefined, existing: [person({ phone: "699 00 00 00" })] }, undefined);
    expect(at({})).toEqual({ field: "displayName", code: "SAME_NAME" });
    expect(at({ personCode: "M-13" })).toEqual({ differs: [{ field: "displayName", value: "Zéphyrin Baobab" }] });
  });

  it("sees one person in two rows when only one has a staff number, and two people when each has their own", () => {
    const second = (codes: [string | null, string | null]) =>
      run(WORKBOOK, {
        answers: { "branch.2": "DLA", "defaultRole.2": "DRIVER" },
        change: (row) =>
          row.sheet === 2 && row.line <= 3 ? { corrections: { displayName: "Zéphyrin Baobab", firstName: null, phone: null, personCode: codes[row.line - 2] ?? null } } : {},
      }).line(3, 2);
    expect(second(["M-1", null])).toMatchObject({ state: "TO_FIX", issues: [{ code: "REPEAT_DIFFERS", other: { line: 2 } }] });
    expect(second([null, "M-1"])).toMatchObject({ state: "TO_FIX", issues: [{ code: "REPEAT_DIFFERS", other: { line: 2 } }] });
    expect(second(["M-1", "M-2"])).toMatchObject({ state: "READY" });
  });

  it("plans what register-person takes", () => {
    const { rows, context } = run(FILE, { answers: ANSWERS, change: guards });
    for (const row of rows.filter((candidate) => candidate.state === "READY")) {
      const [command, ...others] = peopleKind.plan(row.values, "f47ac10b-58cc-4372-a567-0e02b2c3d479", context);
      expect(others).toEqual([]);
      expect(registerPersonCommand.shape.payload.safeParse(command?.payload).success).toBe(true);
    }
  });
});
