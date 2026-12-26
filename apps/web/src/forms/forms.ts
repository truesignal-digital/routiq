import {
  ArrowLeftRight,
  Banknote,
  ClipboardCheck,
  Package,
  PackageCheck,
  PackageOpen,
  QrCode,
  Receipt,
  Route,
  ShoppingCart,
  TriangleAlert,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { ModuleCode, Role } from "@routiq/contracts";
import { contributes, modulePrintForm, type PrintForm } from "../modules/manifest.js";
import { PRINT_FORM_KEYS, type PrintFormKey } from "./keys.js";

const ICONS: Record<PrintFormKey, LucideIcon> = {
  "trip-sheet": Route,
  "problem-report": TriangleAlert,
  "work-order": Wrench,
  "purchase-order": ShoppingCart,
  delivery: PackageCheck,
  "stock-receipt": Package,
  "stock-issue": PackageOpen,
  transfer: ArrowLeftRight,
  "count-sheet": ClipboardCheck,
  "money-voucher": Receipt,
  payment: Banknote,
  "vehicle-codes": QrCode,
};

export interface OfferedForm {
  key: PrintFormKey;
  icon: LucideIcon;
  /** Printed empty, to fill in by hand. */
  blank?: PrintForm["blank"];
  /** The recorded ones, each printed from its line. */
  records?: PrintForm["records"];
  /** Printed on a page of its own. */
  page?: PrintForm["page"];
}

/** The forms this viewer prints: their module is on, and the module offers them to the role. */
export function offeredForms(role: Role | undefined, enabledModules: readonly ModuleCode[] | undefined): OfferedForm[] {
  if (role === undefined || enabledModules === undefined) return [];
  return PRINT_FORM_KEYS.flatMap((key) => {
    const form = contributes("printForms", key, enabledModules) ? modulePrintForm(key) : undefined;
    const blank = form?.blank?.offered(role, enabledModules) === true ? form.blank : undefined;
    const records = form?.records?.offered(role, enabledModules) === true ? form.records : undefined;
    const page = form?.page?.offered(role, enabledModules) === true ? form.page : undefined;
    if (blank === undefined && records === undefined && page === undefined) return [];
    return [{ key, icon: ICONS[key], ...(blank && { blank }), ...(records && { records }), ...(page && { page }) }];
  });
}
