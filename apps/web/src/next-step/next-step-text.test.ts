import type { NextStep } from "@routiq/contracts";
import { afterAll, describe, expect, it } from "vitest";
import { i18n } from "../i18n/index.js";
import { needsSomebodyElse, nextStepSentences, stepsLeft, whatComesNext } from "./next-step-text.js";

const nadege = { name: "Nadège E.", role: "FINANCE", isYou: false } as const;
const paul = { name: "Paul N.", role: "FINANCE", isYou: false } as const;
const herve = { name: "Hervé K.", role: "TECHNICIAN", isYou: false } as const;
const boris = { name: "Boris T.", role: "ADMIN", isYou: false } as const;

const approve: NextStep = { kind: "DECIDE_ENTRY", people: [nadege], others: 0 };
const repair: NextStep = { kind: "REPAIR", people: [herve], others: 0 };
const release: NextStep = { kind: "RELEASE", people: [boris], others: 0 };

async function say(language: "en" | "fr-CM", steps: readonly NextStep[]) {
  await i18n.changeLanguage(language);
  return nextStepSentences(i18n.t, language, steps);
}

afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

describe("nextStepSentences", () => {
  it("names one person with their role", async () => {
    expect(await say("en", [approve])).toEqual(["Nadège E. (Finance) has to approve it."]);
    expect(await say("fr-CM", [approve])).toEqual(["Nadège E. (Finance) doit l'approuver."]);
  });

  it("joins several people with 'or', because any one of them is enough", async () => {
    const steps: NextStep[] = [{ ...approve, people: [nadege, paul], others: 2 }];
    expect(await say("en", steps)).toEqual(["Nadège E., Paul N., or 2 other people (Finance) have to approve it."]);
    expect(await say("fr-CM", [{ ...approve, people: [nadege, paul] }])).toEqual([
      "Nadège E. ou Paul N. (Finance) doit l'approuver.",
    ]);
  });

  it("tells the reader when it is up to them, and when nobody can", async () => {
    expect(await say("en", [{ ...approve, people: [{ ...nadege, isYou: true }] }])).toEqual(["You can approve it."]);
    // A repair that waits for an approval is not theirs to start yet.
    const mine: NextStep = { ...repair, people: [{ ...herve, isYou: true }] };
    expect((await say("en", [approve, mine])).at(-1)).toBe("Then you can repair it.");
    expect(await say("en", [mine])).toEqual(["You can repair it."]);
    expect(await say("en", [{ ...approve, people: [] }])).toEqual(["Nobody in the company can approve it yet."]);
  });

  it("puts the steps in order", async () => {
    expect(await say("en", [release, repair])).toEqual([
      "The asset cannot be used until Boris T. (Administrator) puts it back on the road.",
      "Then Hervé K. (Technician) repairs it.",
    ]);
  });
});

describe("whatComesNext", () => {
  it("says first that nobody has to approve, then who works next", async () => {
    await i18n.changeLanguage("en");
    expect(whatComesNext(i18n.t, "en", "create-work-order", [repair])).toEqual([
      "Nobody has to approve it.",
      "Hervé K. (Technician) repairs it next.",
    ]);
    expect(whatComesNext(i18n.t, "en", "record-expense", [])).toEqual(["Nobody has to approve it."]);
    expect(whatComesNext(i18n.t, "en", "record-expense", [approve])).toEqual([
      "Nadège E. (Finance) has to approve it.",
    ]);
    // The repair itself was approved before it began.
    expect(whatComesNext(i18n.t, "en", "complete-work-order", [approve])).toEqual([
      "Nadège E. (Finance) has to approve the cost before it is counted.",
    ]);
  });

  it("says nothing about approval for what never needs one", async () => {
    await i18n.changeLanguage("en");
    expect(whatComesNext(i18n.t, "en", "report-issue", [])).toEqual([]);
    expect(whatComesNext(i18n.t, "en", "approve-work-order", [repair])).toEqual([
      "Hervé K. (Technician) repairs it next.",
    ]);
  });
});

describe("what is left once the server answered", () => {
  it("drops an approval the record no longer waits for", () => {
    expect(stepsLeft([approve], { recordStatus: "POSTED" })).toEqual([]);
    expect(stepsLeft([approve], { recordStatus: "SUBMITTED" })).toEqual([approve]);
    expect(stepsLeft([release], { recordStatus: "COMPLETED" })).toEqual([release]);
  });

  it("keeps the approval of a cost that waits beside a finished repair", () => {
    const cost = (status: "SUBMITTED" | "POSTED") => [{ entityType: "financial_entry" as const, id: "e1", status, warnings: [] }];
    expect(stepsLeft([approve, release], { recordStatus: "COMPLETED", children: cost("SUBMITTED") })).toEqual([approve, release]);
    expect(stepsLeft([approve, release], { recordStatus: "COMPLETED", children: cost("POSTED") })).toEqual([release]);
  });

  it("is somebody else's when one step is", () => {
    expect(needsSomebodyElse([])).toBe(false);
    expect(needsSomebodyElse([{ ...approve, people: [{ ...nadege, isYou: true }] }])).toBe(false);
    expect(needsSomebodyElse([approve])).toBe(true);
  });
});
