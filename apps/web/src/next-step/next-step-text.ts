import type { CommandResult, NextStep, NextStepCommand, NextStepKind } from "@routiq/contracts";
import type { TFunction } from "i18next";

/** The sentence each step reads, under `nextStep.<act>`. */
const ACTS = {
  DECIDE_ENTRY: "decide",
  DECIDE_WORK_ORDER: "decide",
  DECIDE_WORK_ORDER_CLOSURE: "decide",
  DECIDE_STOCK_COUNT: "decide",
  DECIDE_PURCHASE_ORDER: "decide",
  DECIDE_TRANSFER_ORDER: "decide",
  PLAN_REPAIR: "plan",
  REPAIR: "repair",
  RELEASE: "release",
  RECEIVE_PURCHASE_ORDER: "receive",
  SEND_TRANSFER: "send",
  RECEIVE_TRANSFER: "arrive",
} as const satisfies Record<NextStepKind, string>;
const actOf = (kind: NextStepKind) => ACTS[kind];

/** "Nadège E. or 2 other people (Finance)": who a step, or a to-do row, waits for. */
export function whoText(
  t: TFunction,
  language: string | undefined,
  step: Pick<NextStep, "people" | "others">,
): string {
  const names = step.people.map((person) => person.name);
  if (step.others > 0) names.push(t("nextStep.others", { count: step.others }));
  return t("nextStep.who", {
    names: new Intl.ListFormat(language, { type: "disjunction" }).format(names),
    role: t(`users.roles.${step.people[0]?.role}`),
  });
}

/** One sentence per step still to come: "Nadège E. (Finance) has to approve it." */
export function nextStepSentences(
  t: TFunction,
  language: string | undefined,
  steps: readonly NextStep[],
  after?: NextStepCommand,
): string[] {
  return steps.map((step, index) => {
    // A finished repair was approved already: only the money it cost still waits.
    const act = step.kind === "DECIDE_ENTRY" && after === "complete-work-order" ? "approveCost" : actOf(step.kind);
    const later = act === "repair" && index > 0;
    if (step.people.some((person) => person.isYou)) return t(later ? "nextStep.repair.thenYou" : `nextStep.${act}.you`);
    if (step.people.length === 0) return t(`nextStep.${act}.nobody`);
    // "Nadège or Paul has to", "Nadège or 2 other people have to": the last name rules the verb.
    const words = { who: whoText(t, language, step), count: Math.max(step.others, 1) };
    return t(later ? "nextStep.repair.then" : `nextStep.${act}.other`, words);
  });
}

/** The commands somebody may have to approve: when nobody has to, that is said before who works next. */
const MAY_NEED_APPROVAL: ReadonlySet<NextStepCommand> = new Set<NextStepCommand>([
  "record-expense",
  "record-revenue",
  "create-work-order",
  "complete-work-order",
  "count-stock",
  "submit-purchase-order",
  "submit-transfer-order",
]);

/** Everything the reader is told about what comes after `after`, in order. */
export function whatComesNext(
  t: TFunction,
  language: string | undefined,
  after: NextStepCommand,
  steps: readonly NextStep[],
): string[] {
  const sentences = nextStepSentences(t, language, steps, after);
  const nobodyApproves = MAY_NEED_APPROVAL.has(after) && !steps.some((step) => actOf(step.kind) === "decide");
  return nobodyApproves ? [t("nextStep.none"), ...sentences] : sentences;
}

/** The server decided the record on the spot: a decision foreseen for it is no longer to come. */
const DECIDED: ReadonlySet<string> = new Set(["POSTED", "APPROVED", "COMPLETED"]);

export function stepsLeft(
  steps: readonly NextStep[],
  outcome: Pick<CommandResult, "recordStatus" | "children">,
): NextStep[] {
  const decided = outcome.recordStatus !== undefined && DECIDED.has(outcome.recordStatus);
  // The cost of a finished repair waits on its own, beside a record that is done.
  const costWaits = (outcome.children ?? []).some((child) => child.status === "SUBMITTED");
  return steps.filter(
    (step) => !(decided && actOf(step.kind) === "decide" && !(costWaits && step.kind === "DECIDE_ENTRY")),
  );
}

export const needsSomebodyElse = (steps: readonly NextStep[]) =>
  steps.some((step) => !step.people.some((person) => person.isYou));
