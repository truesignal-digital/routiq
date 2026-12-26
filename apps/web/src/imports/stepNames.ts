/** Apart from `steps.ts` because the router checks them before an import page is loaded. */
export const IMPORT_STEPS = ["columns", "questions", "rows", "check", "result"] as const;

export type ImportStep = (typeof IMPORT_STEPS)[number];
