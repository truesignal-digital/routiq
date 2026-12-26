import type { TFunction } from "i18next";
import { ConsoleError } from "./api";

/** What to tell the person; a code no screen here expects reads like a console that did not answer. */
export function errorText(t: TFunction, error: unknown): string {
  if (!(error instanceof ConsoleError)) return t("errors.UNREACHABLE");
  switch (error.code) {
    case "SIGN_IN_REFUSED":
      return t("errors.SIGN_IN_REFUSED");
    case "CODE_REFUSED":
      return t("errors.CODE_REFUSED");
    case "STEP_EXPIRED":
      return t("errors.STEP_EXPIRED");
    case "ACCOUNT_CLOSED":
      return t("errors.ACCOUNT_CLOSED");
    case "ACCOUNT_LOCKED":
      return error.retryAfterSeconds === undefined
        ? t("errors.ACCOUNT_LOCKED_FOR_NOW")
        : t("errors.ACCOUNT_LOCKED", { minutes: Math.ceil(error.retryAfterSeconds / 60) });
    default:
      return t("errors.UNREACHABLE");
  }
}
