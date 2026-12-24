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
  "trip",
  "reading",
  "repair",
  "finish-repair",
  "document",
  "receive-items",
  "take-items",
  "order-items",
] as const;

export type ActionChoiceKey = (typeof ACTION_CHOICE_KEYS)[number];
