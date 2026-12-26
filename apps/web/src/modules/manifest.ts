import type { ComponentType } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { Store, UserRound, type LucideIcon } from "lucide-react";
import type {
  ImportKindCode,
  ModuleCode,
  NavCountKey,
  Role,
  ToggleableModuleCode,
  VehicleHistoryKind,
} from "@routiq/contracts";
import type { ActionChoiceKey } from "../action/keys.js";
import type { FormDialogWidth } from "../components/command-form.js";
import type { HomeCardKey } from "../dashboard/cards.js";
import type { PrintFormKey } from "../forms/keys.js";
import { isRouteActive } from "../lib/route-match.js";
import type { Paper, PaperContext, PaperSource } from "../print/paper.js";
import type { LazyScreen } from "../shell/lazy-screen.js";
import type { ShellSection } from "../shell/sections.js";
import type { VehicleTab } from "../vehicle/VehicleTabsNav.js";
import type { PanelForm } from "../vehicle/context.js";
import type { PanelRef, VehicleActionKey } from "../vehicle/model.js";

/**
 * The module contract on the web side (AGENTS.md, "Core vs modules"). Core
 * owns the slots: the sidebar, the phone bar, Home, the Action list, the
 * Forms page, the vehicle's tabs, actions, record panel and timeline, and the fields listed
 * in FIELD_SLOTS.
 * A module fills them through its manifest under `src/modules/<module>/`;
 * the composition entry (`src/modules/index.ts`) installs the manifests, and
 * core reads them here without importing any module. A slot entry no
 * manifest claims belongs to core and is always there.
 *
 * Turning a module off removes every contribution its manifest names, for
 * every role, and a direct link to one of its pages shows that the module is
 * not included without loading its data. The server's module, role and
 * branch gates stay the authority; this only keeps the UI from offering
 * what the server will refuse.
 */

/** A field one module adds to a record another part of the app shows. */
export const FIELD_SLOTS = [
  /** A money entry's link to the work order it pays for (finance entry page, vehicle Money). */
  "entry.workOrderLink",
  /** A money entry's link to the trip it belongs to (finance entry page, vehicle Money). */
  "entry.tripLink",
  /** The fleet list's "Needs attention" tile counting grounded vehicles in its hint. */
  "assets.attentionGrounding",
  /** A trip's money: its entries and net on the trip's page. */
  "trip.money",
  /** A work order's "Parts from the store": what it took from the store, and Issue parts. */
  "workOrder.stockParts",
  /** The vehicle's status sentence naming its last trip, or that it has none. */
  "vehicle.lastTrip",
] as const;
export type FieldSlot = (typeof FIELD_SLOTS)[number];

/**
 * Tabs a module adds to another module's page, or to one of core's (dashboards.html#rule): the
 * Trucks page's Documents tab is the Documents module's, the Trips page's
 * Planning tab the Scheduling module's, the Stock page's Purchase orders tab
 * the Purchasing module's, the People page's Staff tab the Trips module's. Core names each tab's address and words; the host page shows it only while its owner is on, and the shell's
 * gate answers a direct link to it while the owner is off. A tab on a core page has
 * no module's row to take its icon from, so it names one.
 */
export const PAGE_TABS = {
  "assets.documents": { to: "/assets/documents", labelKey: "assets.page.tabs.documents" },
  "activities.planning": { to: "/activities/planning", labelKey: "activities.page.tabs.planning" },
  "stock.orders": { to: "/stock/orders", labelKey: "stock.page.tabs.orders" },
  "people.staff": { to: "/more/people/staff", labelKey: "persons.tabs.staff", icon: UserRound },
} as const satisfies Record<string, { to: string; labelKey: string; icon?: LucideIcon }>;
export type PageTabKey = keyof typeof PAGE_TABS;
export const PAGE_TAB_KEYS = Object.keys(PAGE_TABS) as readonly PageTabKey[];

/** Where a module's sidebar row goes: right after, or right before, the row it names. */
export type NavRowPlace = { after: string } | { before: string };

/** A sidebar row a module adds, placed beside the row `place` names, in its group. */
export interface ModuleNavRow extends Omit<ShellSection, "module"> {
  place: NavRowPlace;
}

const anchorOf = (place: NavRowPlace): string => ("after" in place ? place.after : place.before);

/** A count on a module's row; `listKey` is the query key its list refreshes under. */
export interface ModuleNavCount {
  key: NavCountKey;
  listKey: (workspaceSlug: string | undefined) => unknown[];
}

export type PanelKind = PanelRef["kind"];

/** What the vehicle's panel gives a record a module draws; `form` is the step open on it. */
export interface RecordViewProps {
  id: string;
  form: PanelForm | undefined;
}

/** What Action gives the form it opens. A form that needs no more than this can be a choice as it is. */
export interface ActionFormProps {
  surface: "panel";
  /** After its command committed. */
  onDone: () => void;
  /** Closes Action; the form calls it once it is finished or given up. */
  onDismiss: () => void;
}

/**
 * What a choice of the Action list opens: a form, drawn in the Action dialog
 * and fetched when it is chosen, or a page for a form too long for a dialog.
 */
export type ActionOpens = (
  | {
      form: LazyScreen<ActionFormProps>;
      width?: FormDialogWidth | undefined;
    }
  | { to: string }
) & {
  /** Other modules the choice makes no sense without: a form that asks which vehicle needs ASSETS. */
  needs?: readonly ToggleableModuleCode[] | undefined;
};

/** What the Forms page hands the list of one form's records. */
export interface PrintListProps {
  /** What was typed in the list's search box. */
  search: string | undefined;
}

type OfferedTo = (role: Role, enabledModules: readonly ModuleCode[]) => boolean;

/**
 * A paper on the Forms page (#942): printed empty to fill in by hand, from one
 * of its records, or on a page of its own. `offered` is the module's own role
 * check for it; the server still decides what each one reads.
 */
export interface PrintForm {
  blank?:
    | {
        offered: OfferedTo;
        build: (context: PaperContext, source: PaperSource) => Promise<Paper>;
      }
    | undefined;
  records?: { offered: OfferedTo; list: LazyScreen<PrintListProps> } | undefined;
  page?: { offered: OfferedTo; to: string } | undefined;
}

export interface WebModuleManifest {
  code: ToggleableModuleCode;
  /**
   * Other modules whose code this module's screens import: a form that picks
   * a vehicle, a trip that shows its money. Only these may be imported
   * (`B1 module-boundaries`); anything shared more widely belongs in core.
   * Unlike the contract's `requires`, the vendor may still turn one of them
   * off: whatever it adds here goes with it.
   */
  uses: readonly ToggleableModuleCode[];
  navRows: readonly ModuleNavRow[];
  navCounts: readonly ModuleNavCount[];
  /** Home's tiles and panels. */
  homeCards: readonly HomeCardKey[];
  vehicleTabs: readonly VehicleTab[];
  vehicleActions: readonly VehicleActionKey[];
  /** Record kinds the vehicle's panel opens from `?panel=`. */
  recordPanels: readonly PanelKind[];
  /** The vehicle timeline's filters. */
  historyKinds: readonly VehicleHistoryKind[];
  /** Who may read those kinds, when not everyone; the server decides, this only hides the choice. */
  historyReaders?: readonly Role[] | undefined;
  fields: readonly FieldSlot[];
  /** Tabs it adds to another module's page (PAGE_TABS). */
  pageTabs: readonly PageTabKey[];
  /** The Action choices it answers (`action/keys.ts`), and what each opens. */
  actions: Partial<Record<ActionChoiceKey, ActionOpens>>;
  /** The papers it adds to the Forms page (`forms/keys.ts`). */
  printForms?: Partial<Record<PrintFormKey, PrintForm>> | undefined;
  /**
   * The vehicle panel's form for an action this module adds, when no core
   * file draws it: the panel renders it in place, and the form reads the
   * vehicle from the vehicle context. Lazy, so the module's form loads only
   * when it opens.
   */
  vehicleForms?: Partial<Record<VehicleActionKey, ComponentType>> | undefined;
  /**
   * Where the records of an import (ADR-0021) this module owns are read: its
   * list, and one record's page. Core draws every import screen and knows a
   * kind only by its code.
   */
  importKinds?: Partial<Record<ImportKindCode, ImportKindPages>> | undefined;
  /**
   * What the module draws under the vehicle's status sentence; it reads the
   * vehicle from the vehicle context. Lazy, like the forms.
   */
  vehicleStatus?: ComponentType | undefined;
  /** The record in the vehicle's panel for a kind in `recordPanels`, when no core file draws it. */
  recordViews?: Partial<Record<PanelKind, LazyScreen<RecordViewProps>>> | undefined;
  /** A card at the end of the vehicle's Details tab. It reads the vehicle from the vehicle context. */
  vehicleCard?: LazyScreen | undefined;
}

export interface ImportKindPages {
  icon: LucideIcon;
  listPath: string;
  /** Absent for a record that opens inside its list and has no address. */
  recordPath?: (recordId: string) => string;
}

/** The slots a manifest fills by key, as opposed to nav rows, which it defines whole. */
export type KeyedSlot =
  | "navCounts"
  | "homeCards"
  | "vehicleTabs"
  | "vehicleActions"
  | "recordPanels"
  | "historyKinds"
  | "fields"
  | "pageTabs"
  | "actions"
  | "printForms";

const KEYED_SLOTS: readonly KeyedSlot[] = [
  "navCounts",
  "homeCards",
  "vehicleTabs",
  "vehicleActions",
  "recordPanels",
  "historyKinds",
  "fields",
  "pageTabs",
  "actions",
  "printForms",
];

function keysOf(manifest: WebModuleManifest, slot: KeyedSlot): readonly string[] {
  if (slot === "navCounts") return manifest.navCounts.map((count) => count.key);
  if (slot === "actions") return Object.keys(manifest.actions);
  if (slot === "printForms") return Object.keys(manifest.printForms ?? {});
  return manifest[slot];
}

let installed: readonly WebModuleManifest[] = [];

/** Called once by the composition entry before the app renders (and by the test setup). */
export function installModules(manifests: readonly WebModuleManifest[]): void {
  installed = manifests;
}

export function installedModules(): readonly WebModuleManifest[] {
  return installed;
}

/** The module whose manifest claims this slot entry; undefined means core owns it. */
export function contributionOwner(slot: KeyedSlot, key: string): ToggleableModuleCode | undefined {
  return installed.find((manifest) => keysOf(manifest, slot).includes(key))?.code;
}

/**
 * Whether a slot entry shows for these modules: a core entry always, a
 * module's only while it is on. Unknown modules (membership still loading)
 * show no module's entries.
 */
export function contributes(
  slot: KeyedSlot,
  key: string,
  enabledModules: readonly ModuleCode[] | undefined,
): boolean {
  const owner = contributionOwner(slot, key);
  return owner === undefined || (enabledModules?.includes(owner) ?? false);
}

/** Whether a kind of history may be offered to this role: its module is on and names no narrower readers. */
export function offersHistoryKind(
  kind: VehicleHistoryKind,
  role: Role,
  enabledModules: readonly ModuleCode[] | undefined,
): boolean {
  if (!contributes("historyKinds", kind, enabledModules)) return false;
  const readers = installed.find((manifest) => manifest.historyKinds.includes(kind))?.historyReaders;
  return readers === undefined || readers.includes(role);
}

/** The form a module draws for one of its vehicle actions; undefined when core draws it. */
export function moduleVehicleForm(key: string): ComponentType | undefined {
  for (const manifest of installed) {
    const form = manifest.vehicleForms?.[key as VehicleActionKey];
    if (form !== undefined) return form;
  }
  return undefined;
}

/** Suppliers belong to core, so no module manifest names their list. */
const CORE_IMPORT_KINDS: Partial<Record<ImportKindCode, ImportKindPages>> = {
  SUPPLIERS: { icon: Store, listPath: "/more/suppliers" },
};

/** Where an imported kind's records are read; undefined when no installed module owns it. */
export function importKindPages(kind: ImportKindCode): ImportKindPages | undefined {
  for (const manifest of installed) {
    const pages = manifest.importKinds?.[kind];
    if (pages !== undefined) return pages;
  }
  return CORE_IMPORT_KINDS[kind];
}

/** What the modules that are on draw under the vehicle's status sentence. */
export function moduleVehicleStatus(enabledModules: readonly ModuleCode[]): readonly ComponentType[] {
  return installed.flatMap(({ code, vehicleStatus }) =>
    vehicleStatus !== undefined && enabledModules.includes(code) ? [vehicleStatus] : [],
  );
}

/** The record a module draws in the vehicle's panel; undefined when core draws it. */
export function moduleRecordView(kind: PanelKind): LazyScreen<RecordViewProps> | undefined {
  for (const manifest of installed) {
    const view = manifest.recordViews?.[kind];
    if (view !== undefined) return view;
  }
  return undefined;
}

/** The Details cards of the modules that are on. */
export function moduleVehicleCards(enabledModules: readonly ModuleCode[]): { code: ToggleableModuleCode; Card: LazyScreen }[] {
  return installed.flatMap(({ code, vehicleCard }) =>
    vehicleCard !== undefined && enabledModules.includes(code) ? [{ code, Card: vehicleCard }] : [],
  );
}

/** What an Action choice opens; undefined when no installed module answers it. */
export function moduleAction(key: ActionChoiceKey): ActionOpens | undefined {
  for (const manifest of installed) {
    const opens = manifest.actions[key];
    if (opens !== undefined) return opens;
  }
  return undefined;
}

/** How a paper of the Forms page is printed; undefined when no installed module prints it. */
export function modulePrintForm(key: PrintFormKey): PrintForm | undefined {
  for (const manifest of installed) {
    const form = manifest.printForms?.[key];
    if (form !== undefined) return form;
  }
  return undefined;
}

/** Every form the Action list opens, every record a module draws and every vehicle card, for the background fetch of their code. */
export function moduleParts(): Pick<LazyScreen, "preload">[] {
  return installed.flatMap(({ actions, recordViews, vehicleCard }) => [
    ...Object.values(actions).flatMap((opens) => ("form" in opens ? [opens.form] : [])),
    ...Object.values(recordViews ?? {}),
    ...(vehicleCard === undefined ? [] : [vehicleCard]),
  ]);
}

/** Every module's sidebar rows, each with its owner as `module`. */
export function moduleNavRows(): Array<ShellSection & { place: NavRowPlace }> {
  return installed.flatMap((manifest) =>
    manifest.navRows.map((row) => ({ ...row, module: manifest.code })),
  );
}

/**
 * The module owning a page, by the subtree of one of its sidebar rows. A tab
 * another module adds (PAGE_TABS) belongs to that module, named by the tab's
 * own words under the host page's row, or by the tab alone on a core page.
 */
export function pageOwner(
  pathname: string,
): { code: ToggleableModuleCode; row: Pick<ModuleNavRow, "labelKey" | "icon"> } | undefined {
  const tab = PAGE_TAB_KEYS.find((key) => isRouteActive(PAGE_TABS[key].to, pathname));
  const tabOwner = tab === undefined ? undefined : contributionOwner("pageTabs", tab);
  for (const manifest of installed) {
    for (const row of manifest.navRows) {
      if (tab !== undefined && tabOwner !== undefined && isRouteActive(row.match ?? row.to, pathname)) {
        return { code: tabOwner, row: { ...row, labelKey: PAGE_TABS[tab].labelKey } };
      }
    }
  }
  if (tab !== undefined && tabOwner !== undefined) {
    const place: { labelKey: string; icon?: LucideIcon } = PAGE_TABS[tab];
    if (place.icon !== undefined) return { code: tabOwner, row: { labelKey: place.labelKey, icon: place.icon } };
  }
  for (const manifest of installed) {
    for (const row of manifest.navRows) {
      if (isRouteActive(row.match ?? row.to, pathname)) return { code: manifest.code, row };
    }
  }
  return undefined;
}

/** What each core slot holds, for checking the references a manifest makes. */
export interface SlotCatalogue {
  keys: Record<KeyedSlot, readonly string[]>;
  /** Sidebar rows core defines itself, by key. */
  coreNavRows: readonly string[];
  /** Codes with a contract manifest (`MODULE_MANIFESTS`). */
  modules: readonly ToggleableModuleCode[];
}

/**
 * Everything wrong with a set of web manifests, in words; empty when they
 * hold: a module without a contract manifest or with two web ones, a key no
 * slot has, an entry two owners claim, and a row placed after a row that
 * does not exist.
 */
export function webManifestProblems(
  manifests: readonly WebModuleManifest[],
  catalogue: SlotCatalogue,
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const manifest of manifests) {
    if (seen.has(manifest.code)) problems.push(`${manifest.code} has two web manifests`);
    seen.add(manifest.code);
    if (!catalogue.modules.includes(manifest.code)) problems.push(`${manifest.code} has no contract manifest`);
    for (const used of manifest.uses) {
      if (used === manifest.code) problems.push(`${manifest.code} uses itself`);
      else if (!catalogue.modules.includes(used)) problems.push(`${manifest.code} uses ${used}, which has no contract manifest`);
    }
  }

  for (const slot of KEYED_SLOTS) {
    const owners = new Map<string, string>();
    for (const manifest of manifests) {
      for (const key of keysOf(manifest, slot)) {
        if (!catalogue.keys[slot].includes(key)) problems.push(`${manifest.code} names ${slot} "${key}", which does not exist`);
        const owner = owners.get(key);
        if (owner !== undefined) problems.push(`${slot} "${key}" is claimed by ${owner} and ${manifest.code}`);
        owners.set(key, manifest.code);
      }
    }
  }

  const rowKeys = new Set(catalogue.coreNavRows);
  const rows = manifests.flatMap((manifest) => manifest.navRows.map((row) => ({ code: manifest.code, row })));
  for (const { code, row } of rows) {
    if (rowKeys.has(row.key)) problems.push(`sidebar row "${row.key}" of ${code} already exists`);
    rowKeys.add(row.key);
  }
  for (const { code, row } of rows) {
    const anchor = anchorOf(row.place);
    if (!rowKeys.has(anchor)) problems.push(`sidebar row "${row.key}" of ${code} is placed by "${anchor}", which does not exist`);
  }
  return problems;
}
