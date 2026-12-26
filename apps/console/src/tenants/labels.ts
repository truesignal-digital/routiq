import type { ConsoleModuleLock, ConsoleWorkspace } from "@routiq/contracts/console";
import type { TFunction } from "i18next";
import { formatList } from "../lib/format";

export type ConsoleModule = ConsoleWorkspace["modules"][number];
export type ModuleCode = ConsoleModule["code"];

export function moduleNames(t: TFunction, codes: readonly ModuleCode[], language: string): string {
  return formatList(codes.map((code) => t(`modules.${code}.name`)), language);
}

export function typeText(t: TFunction, presets: ConsoleWorkspace["presets"], language: string): string {
  if (presets.length === 0) return t("types.none");
  return formatList(presets.map((code) => t(`types.${code}`)), language);
}

/** Why the switch cannot move now, and what to do first. */
export function lockText(t: TFunction, lock: ConsoleModuleLock, language: string): string {
  return t(`company.modules.lock.${lock.code}`, {
    modules: moduleNames(t, lock.modules, language),
    count: lock.modules.length,
  });
}
