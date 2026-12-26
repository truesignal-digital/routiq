import { plateKey } from "@routiq/contracts";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import type { AuthContext } from "../auth/types.js";
import { assets, branches, parties } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import type { FieldValues, ImportChoice, RowIssue } from "./kind.js";
import { plain } from "./values.js";

/** What several kinds of record read about the company, and the words they compare. */

export interface BranchRefs {
  /** The branches this person may write to. */
  branches: readonly ImportChoice[];
  /** The company has one branch, so there is nothing to ask. */
  onlyBranch: string | undefined;
}

export async function loadBranches(tx: TenantTx, auth: AuthContext): Promise<BranchRefs> {
  const rows = await tx
    .select({ id: branches.id, code: branches.code, name: branches.name })
    .from(branches)
    .where(and(eq(branches.workspaceId, auth.workspaceId), eq(branches.active, true)))
    .orderBy(asc(branches.name));
  const scope = auth.branchScope;
  const allowed = rows.filter((branch) => scope === "ALL" || scope.includes(branch.id));
  return {
    branches: allowed.map((branch) => ({ code: branch.code, labelFr: branch.name, labelEn: branch.name })),
    onlyBranch: rows.length === 1 ? allowed[0]?.code : undefined,
  };
}

/** "Magasin Douala" names one branch. Two, or none, is no suggestion. */
export function choiceInName(name: string, choices: readonly ImportChoice[]): string | undefined {
  const words = ` ${plain(name)} `;
  const found = choices.filter((choice) =>
    [choice.labelFr, choice.labelEn, choice.code, ...(choice.names ?? [])].some((own) => own.length >= 3 && words.includes(` ${plain(own)} `)),
  );
  return found.length === 1 ? found[0]?.code : undefined;
}

export function text(values: FieldValues, field: string): string | undefined {
  const value = values[field];
  return value === undefined ? undefined : String(value);
}

/** "LT.318.EF", "lt318ef" and "LT 318 EF" are one plate, written the usual way. */
export function tidyPlate(plate: string): string {
  const upper = plate.toUpperCase().replace(/[\s.\u00a0-]+/g, " ").trim();
  const usual = /^([A-Z]{2}) ?(\d{3,4}) ?([A-Z]{1,2})$/.exec(upper);
  return usual === null ? upper : `${usual[1]} ${usual[2]} ${usual[3]}`;
}

/** Without dots too: the shared `plateKey` keeps them, and paper files use them. */
export function plateIdentity(plate: string): string {
  return plateKey(plate.replace(/\./g, ""));
}

/** The day itself at the company's midnight. The time is unknown, and no screen shows one. */
export function dayStart(day: string, timezone: string): string {
  const utc = new Date(`${day}T00:00:00Z`);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(utc);
  const part = (type: string) => Number(parts.find((candidate) => candidate.type === type)?.value);
  const shown = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
  return new Date(utc.getTime() - (shown - utc.getTime())).toISOString();
}

/** Active suppliers by their name in plain words. */
export async function loadSuppliers(tx: TenantTx, auth: AuthContext): Promise<ReadonlyMap<string, string>> {
  const rows = await tx
    .select({ id: parties.id, name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.workspaceId, auth.workspaceId), eq(parties.active, true), isNotNull(parties.supplierKind)));
  return new Map(rows.map((row) => [plain(row.name), row.id]));
}

export interface FleetVehicle {
  id: string;
  assetCode: string;
  plate: string | null;
  /** It was sold, retired or written off, so nothing can be added to it. */
  gone: boolean;
}

const GONE = ["SOLD", "RETIRED", "WRITTEN_OFF"];

/** The vehicles this person may write to. One of another branch is as unknown as one that does not exist. */
export async function loadFleet(tx: TenantTx, auth: AuthContext): Promise<FleetVehicle[]> {
  const rows = await tx
    .select({ id: assets.id, assetCode: assets.assetCode, plate: assets.registrationNumber, status: assets.lifecycleStatus, branchId: assets.branchId })
    .from(assets)
    .where(eq(assets.workspaceId, auth.workspaceId))
    .orderBy(asc(assets.assetCode));
  const scope = auth.branchScope;
  return rows
    .filter((row) => scope === "ALL" || scope.includes(row.branchId))
    .map(({ id, assetCode, plate, status }) => ({ id, assetCode, plate, gone: GONE.includes(status) }));
}

/** By its plate however it is written, else by its code. */
export function vehicleNamed(fleet: readonly FleetVehicle[], name: string | undefined): FleetVehicle | undefined {
  if (name === undefined) return undefined;
  const plate = plateIdentity(name);
  return (
    fleet.find((vehicle) => vehicle.plate !== null && plateIdentity(vehicle.plate) === plate) ??
    fleet.find((vehicle) => plain(vehicle.assetCode) === plain(name))
  );
}

/** Writes the vehicle the way ROUTIQ does, or says why the row cannot go to it. */
export function settleVehicle(values: Record<string, string | number>, fleet: readonly FleetVehicle[]): RowIssue[] {
  const named = text(values, "vehicle");
  if (named === undefined) return [];
  const vehicle = vehicleNamed(fleet, named);
  if (vehicle === undefined) return [{ field: "vehicle", code: "UNKNOWN_VEHICLE" }];
  values["vehicle"] = vehicle.plate ?? vehicle.assetCode;
  return vehicle.gone ? [{ field: "vehicle", code: "VEHICLE_GONE" }] : [];
}

export const VEHICLE_NAMES = [
  "Immatriculation", "Immat.", "N° immatriculation", "Numéro d'immatriculation", "Plaque", "Plaque d'immatriculation", "Matricule", "Véhicule",
  "Camion", "Code véhicule", "Code du véhicule", "N° parc", "Numéro de parc", "Registration number", "Registration", "Reg no", "Plate",
  "Plate number", "Licence plate", "License plate", "Vehicle", "Truck", "Vehicle code", "Fleet number",
] as const;
