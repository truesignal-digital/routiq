import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, render } from "@testing-library/react";
import { vi } from "vitest";
import type {
  ActivityDetail,
  ActivityListItem,
  AssetAttentionItem,
  AssetCode,
  AssetDetail,
  AssetDocumentRead,
  AssetFinanceResponse,
  AssetLookup,
  AssetWarrantyRead,
  FinancialEntryDetail,
  FinancialEntryListItem,
  FleetUsageResponse,
  IssueDetail,
  IssueListItem,
  MaintenanceInbox,
  ModuleCode,
  NextStep,
  NoteDetail,
  PrincipalType,
  Role,
  StockIssueListItem,
  SupplierListItem,
  VehicleHistoryItem,
  VehicleStory,
  HistoryPerson,
  WorkOrderDetail,
  WorkOrderListItem,
} from "@routiq/contracts";
import { sessionStore } from "../../auth/store.js";
import { i18n } from "../../i18n/index.js";
import { router as applicationRouter } from "../../router.js";
import { ALL_MODULES, ASSET_ID, BRANCH_ID, asset as assetFixture, finance as financeFixture, me, vehicleStory } from "./fixtures.js";
import { QUERY_DEFAULTS } from "../../lib/query-defaults.js";

export const identity = { username: "vehicle-test", workspaceSlug: "vehicle-test" };

export interface VehicleScenario {
  role: Role;
  /**
   * Members who can sign in through the login screen, by username; each gets
   * the token `token-<username>`, and `/v1/me` answers the role behind the
   * bearer token (`role` for the session the harness opens with).
   */
  members?: Record<string, Role>;
  /** Open with nobody signed in, as a code scanned with the phone's camera does. */
  signedOut?: boolean;
  /** Someone else set the member's PIN: sign-in and `/v1/me` ask for a new one until `change-my-pin`. */
  pinChangeRequired?: boolean;
  modules?: ModuleCode[];
  principalType?: PrincipalType;
  /** The workspace's time zone `/v1/me` names; the fixture's Douala otherwise. */
  timezone?: string;
  width?: number;
  locale?: "en" | "fr-CM";
  asset?: AssetDetail;
  /**
   * The vehicle as successive reads find it — the first read gets the first,
   * the last repeats — for a change made elsewhere between two reads.
   */
  assetReads?: AssetDetail[];
  /** HTTP status for the vehicle read, when it should fail. */
  assetStatus?: number;
  /**
   * Keep the Query client's own retry defaults (three retries, backoff from
   * 1 s) instead of the harness's none-and-instant, to test a read's retry.
   */
  defaultRetries?: boolean;
  attention?: AssetAttentionItem[];
  /** HTTP status for the attention read, when it should fail. */
  attentionStatus?: number;
  /** The attention read answers only once this settles, to see the page while it loads. */
  attentionHeld?: Promise<unknown>;
  /** HTTP status for the list of possible assigned drivers, when it should fail. */
  candidatesStatus?: number;
  /** The list of possible assigned drivers answers only once this settles. */
  candidatesHeld?: Promise<unknown>;
  /** `/v1/assets/codes`; null is a server without a public address. */
  codes?: AssetCode[] | null;
  /** What `/v1/assets/lookup` answers for a typed number; a number is an HTTP status. */
  lookup?: (number: string | null) => AssetLookup["vehicles"] | number;
  finance?: (periodCode: string | null) => AssetFinanceResponse;
  /** The fleet's month; unanswered, the page leaves out what it would say. */
  usage?: FleetUsageResponse;
  /** The vehicle's stories; left out, each line of `history` is its own. */
  stories?: VehicleStory[];
  storiesNextCursor?: string | null;
  /** The lines an opened story answers with, newest first. */
  history?: VehicleHistoryItem[];
  historyNextCursor?: string | null;
  /** Who the history can be narrowed to. */
  historyPeople?: HistoryPerson[];
  workOrders?: WorkOrderListItem[];
  workOrderDetails?: WorkOrderDetail[];
  /** The parts the store gave to any work order. */
  storeParts?: StockIssueListItem[];
  issues?: IssueListItem[];
  /** Maintenance's first page. */
  inbox?: MaintenanceInbox;
  issueDetails?: IssueDetail[];
  entries?: FinancialEntryListItem[];
  entryDetails?: FinancialEntryDetail[];
  trips?: ActivityListItem[];
  tripDetails?: ActivityDetail[];
  documents?: AssetDocumentRead[];
  warranties?: AssetWarrantyRead[];
  suppliers?: SupplierListItem[];
  notes?: NoteDetail[];
  /** Who acts next on whatever is asked about; unanswered, the page names the job instead. */
  nextSteps?: NextStep[];
  /** What a command answers; defaults to a committed result. */
  command?: (name: string, body: CommandBody) => { status: number; body: unknown };
}

export interface CommandBody {
  version: number;
  envelope: Record<string, unknown>;
  payload: Record<string, unknown>;
}

export interface Recorded {
  requests: Array<{ url: URL; method: string; bearer: string | undefined }>;
  commands: Array<{ name: string; body: CommandBody }>;
}

/** A vehicle's code as the server answers it, on an address the browser is not on. */
export function printedCode({ id, assetCode, registrationNumber }: Omit<AssetCode, "address">): AssetCode {
  return { id, assetCode, registrationNumber, address: `https://fleet.example.test/assets/${id}?company=vehicle-test` };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/**
 * Only the HTTP boundary is replaced: the application's router, shell,
 * permission helpers and the workspace itself are the real ones.
 */
export async function openVehicle(path: string, scenario: VehicleScenario) {
  const recorded: Recorded = { requests: [], commands: [] };
  const width = scenario.width ?? 1280;
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width") ? width >= 768 : width < 768,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
  const vehicle = scenario.asset ?? assetFixture();
  let assetReadCount = 0;
  let pinChangeRequired = scenario.pinChangeRequired === true;

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = init?.method ?? "GET";
    const bearer = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "");
    recorded.requests.push({ url, method, bearer });
    const p = url.pathname;

    if (method === "POST" && p.startsWith("/v1/commands/")) {
      const name = decodeURIComponent(p.slice("/v1/commands/".length));
      const body = JSON.parse(String(init?.body)) as CommandBody;
      recorded.commands.push({ name, body });
      if (name === "change-my-pin") pinChangeRequired = false;
      const answer = scenario.command?.(name, body) ?? {
        status: 200,
        body: {
          commandId: body.envelope["commandId"],
          recordId: "00000000-0000-4000-8000-0000000000f9",
          rowVersion: 2,
          warnings: [],
          idempotentReplay: false,
        },
      };
      return json(answer.body, answer.status);
    }

    if (p.endsWith("/download-url")) return json({ url: `https://files.test${p}` });

    const byId = <T extends { id: string }>(items: readonly T[] | undefined, id: string) =>
      items?.find((item) => item.id === id);
    const last = p.split("/").pop() ?? "";

    if (method === "POST" && p === "/v1/auth/login") {
      const { username } = JSON.parse(String(init?.body)) as { username: string };
      if (scenario.members?.[username] === undefined) {
        return json({ error: { code: "INVALID_CREDENTIALS" } }, 401);
      }
      return json({
        token: `token-${username}`,
        expiresAt: "2099-01-01T00:00:00.000Z",
        ...(pinChangeRequired ? { pinChangeRequired } : {}),
      });
    }
    if (p === "/v1/me") {
      const member = bearer?.startsWith("token-") ? scenario.members?.[bearer.slice("token-".length)] : undefined;
      return json({
        ...me(member ?? scenario.role, scenario.modules ?? ALL_MODULES),
        principalType: scenario.principalType ?? "HUMAN",
        ...(pinChangeRequired ? { pinChangeRequired } : {}),
        ...(scenario.timezone === undefined ? {} : { timezone: scenario.timezone }),
      });
    }
    if (p === "/v1/reference/asset-registration") {
      return json({
        assetClasses: [{ code: "TRUCK", labelFr: "Camion", labelEn: "Truck", templateCode: "TRUCKING" }],
        branches: [{ id: BRANCH_ID, code: "DLA", name: "Douala" }],
      });
    }
    if (p === "/v1/assets") return json({ items: [], nextCursor: null });
    if (p === `/v1/assets/${ASSET_ID}`) {
      const reads = scenario.assetReads ?? [];
      const read = reads.length === 0 ? vehicle : (reads[assetReadCount] ?? reads[reads.length - 1] ?? vehicle);
      assetReadCount += 1;
      return scenario.assetStatus === undefined
        ? json(read)
        : json({ error: { code: "REFERENCE_NOT_FOUND" } }, scenario.assetStatus);
    }
    if (p === "/v1/assets/codes") {
      return json({ codes: scenario.codes === undefined ? [printedCode(vehicle)] : scenario.codes });
    }
    if (p === "/v1/assets/lookup") {
      const found = scenario.lookup?.(url.searchParams.get("number")) ?? [];
      return typeof found === "number" ? json({}, found) : json({ vehicles: found });
    }
    if (p === `/v1/assets/${ASSET_ID}/attention`) {
      await scenario.attentionHeld;
      if (scenario.attentionStatus !== undefined) {
        return json({ error: { code: "INTERNAL" } }, scenario.attentionStatus);
      }
      return json({ assetId: ASSET_ID, businessDate: "2026-09-25", items: scenario.attention ?? [] });
    }
    if (p === `/v1/assets/${ASSET_ID}/finance`) {
      const period = url.searchParams.get("periodCode");
      return json((scenario.finance ?? ((code) => financeFixture(code ?? "2026-09")))(period));
    }
    if (p === "/v1/assets/usage" && scenario.usage !== undefined) return json(scenario.usage);
    if (p === `/v1/assets/${ASSET_ID}/stories`) {
      const stories = scenario.stories ?? (scenario.history ?? []).map((line) => vehicleStory(line));
      const later = url.searchParams.has("cursor");
      return json({
        items: later ? [] : stories,
        nextCursor: later ? null : (scenario.storiesNextCursor ?? null),
        people: later ? [] : (scenario.historyPeople ?? []),
      });
    }
    if (p === `/v1/assets/${ASSET_ID}/history`) {
      const items = scenario.history ?? [];
      return json({
        items: url.searchParams.has("cursor") ? [] : items,
        nextCursor: url.searchParams.has("cursor") ? null : (scenario.historyNextCursor ?? null),
      });
    }
    if (p === `/v1/assets/${ASSET_ID}/readings`) return json({ items: [], nextCursor: null });
    if (p === `/v1/assets/${ASSET_ID}/custodian-candidates`) {
      await scenario.candidatesHeld;
      if (scenario.candidatesStatus !== undefined) return json({}, scenario.candidatesStatus);
      return json({ items: [{ membershipId: "00000000-0000-4000-8000-000000000091", displayName: "Boris", role: "ADMIN" }] });
    }
    if (p === `/v1/assets/${ASSET_ID}/documents`) {
      return json({ assetId: ASSET_ID, documents: scenario.documents ?? [] });
    }
    if (p === `/v1/assets/${ASSET_ID}/warranties`) {
      return json({ assetId: ASSET_ID, warranties: scenario.warranties ?? [] });
    }
    if (p === "/v1/suppliers" && scenario.suppliers !== undefined) {
      return json({ items: scenario.suppliers, nextCursor: null });
    }
    if (p === "/v1/work-orders") return json({ items: scenario.workOrders ?? [], nextCursor: null });
    if (p.startsWith("/v1/work-orders/")) {
      const detail = byId(scenario.workOrderDetails, last);
      return detail === undefined ? json({ error: { code: "REFERENCE_NOT_FOUND" } }, 404) : json(detail);
    }
    if (p === "/v1/maintenance/inbox") return json(scenario.inbox ?? { sections: [], doneWindowDays: 7 });
    if (p === "/v1/stock/issues") return json({ items: scenario.storeParts ?? [] });
    if (p === "/v1/issues") return json({ items: scenario.issues ?? [], nextCursor: null });
    if (p.startsWith("/v1/issues/")) {
      const detail = byId(scenario.issueDetails, last);
      return detail === undefined ? json({ error: { code: "REFERENCE_NOT_FOUND" } }, 404) : json(detail);
    }
    if (p === "/v1/finance/entries") return json({ entries: scenario.entries ?? [], nextCursor: null });
    if (p.startsWith("/v1/finance/entries/")) {
      const detail = byId(scenario.entryDetails, last);
      return detail === undefined ? json({ error: { code: "REFERENCE_NOT_FOUND" } }, 404) : json(detail);
    }
    if (p.startsWith("/v1/notes/")) {
      const detail = byId(scenario.notes, last);
      return detail === undefined ? json({ error: { code: "REFERENCE_NOT_FOUND" } }, 404) : json(detail);
    }
    if (p === "/v1/activities") return json({ items: scenario.trips ?? [], nextCursor: null });
    if (p.startsWith("/v1/activities/")) {
      const detail = byId(scenario.tripDetails, last);
      return detail === undefined ? json({ error: { code: "REFERENCE_NOT_FOUND" } }, 404) : json(detail);
    }
    if (p === "/v1/categories") {
      const kind = url.searchParams.get("kind");
      const categories =
        kind === "ISSUE_TYPE"
          ? [
              { code: "BRAKES", labelFr: "Freins", labelEn: "Brakes", defaultSafetyCritical: true },
              { code: "BODYWORK", labelFr: "Carrosserie", labelEn: "Bodywork", defaultSafetyCritical: false },
            ]
          : kind === "EXPENSE_CATEGORY"
            ? [
                { code: "FUEL", labelFr: "Carburant", labelEn: "Fuel", defaultSafetyCritical: false },
                { code: "REPAIRS", labelFr: "Réparations", labelEn: "Repairs", defaultSafetyCritical: false },
              ]
            : kind === "REVENUE_CATEGORY"
              ? [{ code: "FREIGHT", labelFr: "Fret", labelEn: "Freight", defaultSafetyCritical: false }]
              : kind === "FUEL_TYPE"
                ? [
                    { code: "DIESEL", labelFr: "Gasoil", labelEn: "Diesel", defaultSafetyCritical: false },
                    { code: "PETROL", labelFr: "Essence", labelEn: "Petrol", defaultSafetyCritical: false },
                    { code: "OTHER", labelFr: "Autre", labelEn: "Other", defaultSafetyCritical: false },
                  ]
                : [];
      return json({ kind, categories });
    }
    if (p.startsWith("/v1/history/")) return json({ items: [], nextCursor: null, people: [] });
    if (p === "/v1/dashboard") return json({});
    if (p === "/v1/next-step" && scenario.nextSteps !== undefined) return json({ steps: scenario.nextSteps });
    throw new Error(`Unexpected request: ${method} ${p}`);
  });

  await i18n.changeLanguage(scenario.locale ?? "en");
  if (scenario.signedOut !== true) {
    sessionStore.save({ ...identity, token: "vehicle-test-token", expiresAt: "2099-01-01T00:00:00Z" });
  }
  // Reads that set their own `retry` still retry here, but without the backoff.
  const client = new QueryClient({
    defaultOptions: {
      queries: { ...QUERY_DEFAULTS, ...(scenario.defaultRetries === true ? {} : { retry: false, retryDelay: 0 }) },
    },
  });
  const history = createMemoryHistory({ initialEntries: [path] });
  const router: typeof applicationRouter = createRouter({ ...applicationRouter.options, history, context: { queryClient: client } });
  await act(async () => {
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });
  return { ...recorded, recorded, history, router, client };
}

/** The requests that asked for a path, for "was it fetched at all" checks. */
export function requested(recorded: Recorded, pathname: string): Array<URL> {
  return recorded.requests.filter((request) => request.url.pathname === pathname).map((request) => request.url);
}

export async function closeVehicle(client?: QueryClient) {
  client?.clear();
  sessionStore.logout(identity);
  vi.unstubAllGlobals();
  localStorage.clear();
  await i18n.changeLanguage("fr-CM");
}
