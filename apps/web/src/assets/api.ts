import {
  assetLifecycleStatuses,
  type AssetLifecycleStatus,
  type AssetAvailabilityFilter,
  type AssetCodes,
  type AssetListItem,
  type AssetListResponse,
  type AssetLookup,
  type AssetOverview,
  type AssetSummary,
  type AssetWarrantiesReadResponse,
} from "@routiq/contracts";

export interface AssetListParams {
  status?: readonly AssetLifecycleStatus[];
  /** The Attention tile's set; the server decides what it covers. */
  attention?: true;
  /** The Overview's tiles (#665): the same rule `/v1/assets/overview` counts by. */
  availability?: AssetAvailabilityFilter;
  category?: string;
  branchId?: string;
  search?: string;
  /** `field:asc|desc` over the read's declared sortFields; the cursor is keyed on it. */
  sort?: string;
  cursor?: string;
  limit?: number;
}

/** The list filters the summary shares. A status would count inside one bucket. */
export type AssetSummaryParams = Omit<
  AssetListParams,
  "status" | "attention" | "availability" | "sort" | "cursor" | "limit"
>;

/** One vehicle, one branch, or everything the member reaches. */
export interface AssetCodesParams {
  assetId?: string;
  branchId?: string;
}

export type { AssetListResponse, AssetOverview, AssetSummary };

function assetQuery(params: AssetListParams): string {
  const query = new URLSearchParams();
  for (const status of params.status ?? []) query.append("status", status);
  if (params.attention) query.append("attention", "true");
  if (params.availability) query.append("availability", params.availability);
  if (params.category) query.append("category", params.category);
  if (params.branchId) query.append("branchId", params.branchId);
  if (params.search) query.append("search", params.search);
  if (params.sort) query.append("sort", params.sort);
  if (params.cursor) query.append("cursor", params.cursor);
  if (params.limit !== undefined) query.append("limit", String(params.limit));
  const search = query.toString();
  return search === "" ? "" : `?${search}`;
}

async function readJson(
  path: string,
  token: string,
  errorPrefix: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const response = await fetchImpl(path, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });

  if (!response.ok) throw new Error(`${errorPrefix}_${response.status}`);
  return response.json();
}

export async function fetchAssets(
  token: string,
  params: AssetListParams = {},
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<AssetListResponse> {
  const body = await readJson(
    `/v1/assets${assetQuery(params)}`,
    token,
    "ASSET_LIST",
    signal,
    fetchImpl,
  );

  if (!isAssetListResponse(body)) throw new Error("ASSET_LIST_INVALID_RESPONSE");
  return body;
}

export async function fetchAssetSummary(
  token: string,
  params: AssetSummaryParams = {},
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<AssetSummary> {
  const body = await readJson(
    `/v1/assets/summary${assetQuery(params)}`,
    token,
    "ASSET_SUMMARY",
    signal,
    fetchImpl,
  );

  if (!isAssetSummary(body)) throw new Error("ASSET_SUMMARY_INVALID_RESPONSE");
  return body;
}

export async function fetchAssetOverview(
  token: string,
  params: { branchId?: string } = {},
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<AssetOverview> {
  const body = await readJson(
    `/v1/assets/overview${assetQuery(params)}`,
    token,
    "ASSET_OVERVIEW",
    signal,
    fetchImpl,
  );

  if (!isAssetOverview(body)) throw new Error("ASSET_OVERVIEW_INVALID_RESPONSE");
  return body;
}

export async function fetchAssetCodes(
  token: string,
  params: AssetCodesParams = {},
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<AssetCodes> {
  const query = new URLSearchParams(Object.entries(params));
  const body = await readJson(
    `/v1/assets/codes${query.size === 0 ? "" : `?${query}`}`,
    token,
    "ASSET_CODES",
    signal,
    fetchImpl,
  );

  if (!isAssetCodes(body)) throw new Error("ASSET_CODES_INVALID_RESPONSE");
  return body;
}

export async function fetchAssetLookup(
  token: string,
  number: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<AssetLookup> {
  const body = await readJson(
    `/v1/assets/lookup?${new URLSearchParams({ number })}`,
    token,
    "ASSET_LOOKUP",
    signal,
    fetchImpl,
  );

  if (!isAssetLookup(body)) throw new Error("ASSET_LOOKUP_INVALID_RESPONSE");
  return body;
}

export async function fetchAssetWarranties(
  token: string,
  assetId: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<AssetWarrantiesReadResponse> {
  const body = await readJson(`/v1/assets/${assetId}/warranties`, token, "ASSET_WARRANTIES", signal, fetchImpl);

  if (!isAssetWarranties(body)) throw new Error("ASSET_WARRANTIES_INVALID_RESPONSE");
  return body;
}

/**
 * Structural checks over the contract's own types: enough to catch a superseded
 * envelope or a dropped field, without re-policing formats the server owns.
 */
function isAssetWarranties(value: unknown): value is AssetWarrantiesReadResponse {
  return isRecord(value) && Array.isArray(value["warranties"]) && value["warranties"].every(isAssetWarranty);
}

function isAssetWarranty(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["startDate"] === "string" &&
    typeof value["endDate"] === "string" &&
    (value["kmLimit"] === null || typeof value["kmLimit"] === "number") &&
    isRecord(value["supplier"]) &&
    typeof value["supplier"]["id"] === "string" &&
    typeof value["supplier"]["name"] === "string" &&
    nullableString(value["note"]) &&
    nullableString(value["state"]) &&
    typeof value["kmUnknown"] === "boolean" &&
    nullableString(value["endReason"]) &&
    nullableString(value["supersedesWarrantyId"]) &&
    nullableString(value["supersededByWarrantyId"]) &&
    typeof value["createdAt"] === "string" &&
    Array.isArray(value["artifacts"])
  );
}

function isAssetListResponse(value: unknown): value is AssetListResponse {
  if (!isRecord(value)) return false;
  const nextCursor = value["nextCursor"];
  if (nextCursor !== null && typeof nextCursor !== "string") return false;
  const items = value["items"];
  return Array.isArray(items) && items.every(isAssetListItem);
}

function isAssetListItem(value: unknown): value is AssetListItem {
  if (!isRecord(value)) return false;
  const category = value["category"];
  const branch = value["branch"];
  return (
    typeof value["id"] === "string" &&
    typeof value["assetCode"] === "string" &&
    nullableString(value["registrationNumber"]) &&
    nullableString(value["manufacturer"]) &&
    nullableString(value["model"]) &&
    isLifecycleStatus(value["lifecycleStatus"]) &&
    typeof value["grounded"] === "boolean" &&
    typeof value["rowVersion"] === "number" &&
    isRecord(category) &&
    typeof category["code"] === "string" &&
    typeof category["labelFr"] === "string" &&
    typeof category["labelEn"] === "string" &&
    isRecord(branch) &&
    typeof branch["code"] === "string" &&
    typeof branch["name"] === "string"
  );
}

/** A tile owned by a module that is off is null, never a missing key read as zero. */
function isAssetCodes(value: unknown): value is AssetCodes {
  if (!isRecord(value)) return false;
  const codes = value["codes"];
  return codes === null || (Array.isArray(codes) && codes.every(isAssetCode));
}

function isAssetCode(value: unknown): boolean {
  return isNamedVehicle(value) && isRecord(value) && typeof value["address"] === "string";
}

function isAssetLookup(value: unknown): value is AssetLookup {
  return isRecord(value) && Array.isArray(value["vehicles"]) && value["vehicles"].every(isNamedVehicle);
}

function isNamedVehicle(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["assetCode"] === "string" &&
    nullableString(value["registrationNumber"])
  );
}

export function isAssetOverview(value: unknown): value is AssetOverview {
  if (!isRecord(value)) return false;
  const counted = (bucket: unknown) => bucket === null || (isRecord(bucket) && isCount(bucket["count"]));
  return isCount(value["total"]) && isCount(value["canDrive"]) && counted(value["grounded"]) && counted(value["idle"]);
}

/** A missing bucket must never read as zero — a zero is a claim about the fleet. */
function isAssetSummary(value: unknown): value is AssetSummary {
  return (
    isRecord(value) &&
    isCount(value["total"]) &&
    isCount(value["inService"]) &&
    isCount(value["attention"])
  );
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function nullableString(value: unknown): boolean {
  return value === null || typeof value === "string";
}

function isLifecycleStatus(value: unknown): value is AssetLifecycleStatus {
  return (
    typeof value === "string" &&
    assetLifecycleStatuses.some((status) => status === value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
