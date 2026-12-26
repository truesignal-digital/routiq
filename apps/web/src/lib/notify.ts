import { toast } from "@/components/ui/toast.js";
import { i18n } from "../i18n/index.js";

/**
 * Which domain's strings a notification reads. Success titles are
 * domain-specific, so each namespace owns its own; warning and error codes are
 * shared vocabulary and fall back to the root `notify.*` block.
 */
export type NotifyNamespace =
  | "activities"
  | "assets"
  | "branches"
  | "documents"
  | "finance"
  | "imports"
  | "maintenance"
  | "settings"
  | "stock"
  | "suppliers"
  | "users"
  | "vehicle";

export const NOTIFY_KINDS = ["success", "info", "warnings", "errors"] as const;
type NotifyKind = (typeof NOTIFY_KINDS)[number];

/** ICU values for a message that names its record: `{name}`, `{branch}`. */
export type NotifyValues = Readonly<Record<string, string | number>>;

function localizedNotifyMessage(
  namespace: NotifyNamespace,
  kind: NotifyKind,
  key: string,
  values?: NotifyValues,
): string {
  const scoped = `${namespace}.notify.${kind}.${key}`;
  if (i18n.exists(scoped)) return i18n.t(scoped, { ...values });

  const shared = `notify.${kind}.${key}`;
  if (i18n.exists(shared)) return i18n.t(shared);

  // The shared code catalogs (`warnings.*`, `errors.*`) are where a code's
  // wording lives when no domain overrides it.
  const catalog = `${kind}.${key}`;
  if ((kind === "warnings" || kind === "errors") && i18n.exists(catalog)) return i18n.t(catalog);

  console.warn(`[notify] no translation for ${scoped}`);
  const scopedGeneric = `${namespace}.notify.${kind}.generic`;
  const genericKey = i18n.exists(scopedGeneric)
    ? scopedGeneric
    : `notify.${kind}.generic`;
  return i18n.t(genericKey, { code: key });
}

/** One line per distinct warning code, or nothing when there are none. */
function warningLines(
  namespace: NotifyNamespace,
  warnings: readonly string[],
): string | undefined {
  const codes = [...new Set(warnings)];
  if (codes.length === 0) return undefined;
  return codes
    .map((code) => localizedNotifyMessage(namespace, "warnings", code))
    .join("\n");
}

export interface NotifySuccessOptions {
  /** Values for the title's placeholders, such as the record's name. */
  values?: NotifyValues;
  /**
   * What only the caller knows, under the warnings — a composite command's
   * count of embedded records left waiting for an approver, say.
   */
  extraLines?: readonly string[];
  /** One follow-up the toast offers, already localized. */
  action?: { label: string; onClick: () => void };
}

function addSuccessToast(
  title: string,
  lines: readonly (string | undefined)[],
  action: NotifySuccessOptions["action"],
): string {
  const description = lines
    .filter((line): line is string => line !== undefined && line !== "")
    .join("\n");
  return toast.add({
    type: "success",
    title,
    ...(description === "" ? {} : { description }),
    ...(action === undefined
      ? {}
      : { actionProps: { children: action.label, onClick: action.onClick } }),
  });
}

/** The words of the success toast, for a form that says them itself before it closes. */
export function commandSuccessText(
  namespace: NotifyNamespace,
  messageKey: string,
  warnings: readonly string[] = [],
  extraLines: readonly string[] = [],
  values?: NotifyValues,
): { title: string; lines: string[] } {
  return {
    title: localizedNotifyMessage(namespace, "success", messageKey, values),
    lines: [...(warningLines(namespace, warnings)?.split("\n") ?? []), ...extraLines],
  };
}

/**
 * The single success surface for a committed command. Warnings ride in the same
 * toast rather than stacking their own, so one action produces one notification.
 * Returns its id, for `closeToast` once a later one makes it out of date.
 */
export function notifyCommandSuccess(
  namespace: NotifyNamespace,
  messageKey: string,
  warnings: readonly string[] = [],
  options: NotifySuccessOptions = {},
): string {
  return addSuccessToast(
    localizedNotifyMessage(namespace, "success", messageKey, options.values),
    [warningLines(namespace, warnings), ...(options.extraLines ?? [])],
    options.action,
  );
}

/** What became of the file a list was exported to (#884). */
export function notifyExport(outcome: { fileName: string } | "tooLarge" | "failed"): void {
  if (typeof outcome === "object") {
    toast.add({ type: "success", title: i18n.t("dataTable.exported", outcome) });
    return;
  }
  toast.add({
    type: "error",
    title: i18n.t(outcome === "tooLarge" ? "dataTable.exportTooLarge" : "dataTable.exportFailed"),
  });
}

/** The document never reached the browser's printing: its code or a list it needs did not load. */
export function notifyPrintFailed(): void {
  toast.add({ type: "error", title: i18n.t("common.printFailed") });
}

/** The other language did not download; the app stays in this one. Returns the toast's id: a new try makes it out of date. */
export function notifyLanguageFailed(): string {
  return toast.add({ type: "error", title: i18n.t("mySettings.languageFailed") });
}

export function closeToast(id: string): void {
  toast.close(id);
}

export function notifyCommandError(
  namespace: NotifyNamespace,
  code: string,
): void {
  toast.add({
    type: "error",
    priority: "high",
    title: localizedNotifyMessage(namespace, "errors", code),
  });
}

/**
 * A note about a command the user asked for but that did not need sending —
 * "nothing to save" — so it reads as information, not as an error.
 */
export function notifyInfo(
  namespace: NotifyNamespace,
  messageKey: string,
  values?: NotifyValues,
): void {
  toast.add({
    type: "info",
    title: localizedNotifyMessage(namespace, "info", messageKey, values),
  });
}
