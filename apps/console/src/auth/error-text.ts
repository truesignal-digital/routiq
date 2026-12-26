import type { TFunction } from "i18next";
import { ConsoleError } from "../lib/request";

/** What to tell the person; a code no screen here expects reads like a fault of the console. */
export function errorText(t: TFunction, error: unknown): string {
  if (!(error instanceof ConsoleError)) return t("errors.INTERNAL");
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
    case "WORKSPACE_NOT_FOUND":
      return t("errors.WORKSPACE_NOT_FOUND");
    case "MODULE_ALWAYS_ON":
      return t("errors.MODULE_ALWAYS_ON");
    case "MODULE_STILL_REQUIRED":
      return t("errors.MODULE_STILL_REQUIRED");
    case "MODULE_DEPENDENCY_DISABLED":
      return t("errors.MODULE_DEPENDENCY_DISABLED");
    case "UNREACHABLE":
      return t("errors.UNREACHABLE");
    default:
      return t("errors.INTERNAL");
  }
}
