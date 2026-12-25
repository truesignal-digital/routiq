/**
 * What a member can say happened, or is about to happen, in the Action list
 * (docs/specs/simpler-app.md, "Action"). Core names the choices, their words
 * and who sees them; the module that owns the work says what each one opens
 * (`actions` in its manifest).
 */
export const ACTION_CHOICE_KEYS = [
  "problem",
  "fuel",
  "expense",
  "revenue",
  "leave",
  "arrive",
  "trip",
  "reading",
  "repair",
  "finish-repair",
  "document",
  "receive-items",
  "take-items",
  "order-items",
  "send-items",
  "count-items",
] as const;

export type ActionChoiceKey = (typeof ACTION_CHOICE_KEYS)[number];

/** A line of the list that opens a second, shorter list: the jobs of one place, or of one moment. */
export type ActionGroupKey = "store" | "trips";

export type ActionKey = ActionChoiceKey | ActionGroupKey;
