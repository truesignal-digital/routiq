import { assetsQueryOptions } from "../assets/useAssets.js";
import { canApproveEntries, canManagePeriods, canReadFinance, canReadFinanceEntries } from "../finance/permissions.js";
import { searchWindow } from "../finance/entriesWindow.js";
import { canReadOwedList } from "../finance/payments/permissions.js";
import { owedQueryOptions, type OwedParams } from "../finance/payments/useOwed.js";
import { approvalsQueryOptions } from "../finance/useApprovals.js";
import { entriesQueryOptions, type UseEntriesParams } from "../finance/useEntries.js";
import { financeSummaryQueryOptions } from "../finance/useFinanceSummary.js";
import { periodQueryOptions } from "../finance/usePeriod.js";
import { supplierSpendQueryOptions } from "../finance/useSupplierSpend.js";
import { workspaceMonth } from "../lib/workspace-day.js";
import { ALL_BRANCHES, ambientBranchId } from "../shell/branch-context.js";
import { scopedParams } from "../shell/branch-scope.js";
import { ensure, ensureList, scope, settle, type LoaderArgs } from "./scope.js";

interface MoneySearch {
  status?: string | undefined;
  direction?: string | undefined;
  periodCode?: string | undefined;
  economicMonth?: string | undefined;
  economicFrom?: string | undefined;
  economicTo?: string | undefined;
  evidence?: string | undefined;
  assetId?: string | undefined;
  vehicle?: string | undefined;
  search?: string | undefined;
  supplier?: string | undefined;
  category?: string | undefined;
  recordedBy?: string | undefined;
  view?: string | undefined;
  branch?: "all" | undefined;
}

/**
 * The Money page as FinanceEntriesScreen first asks for it (#314): the tiles,
 * the entries under the URL's lens, the asset filter's first page, and, in the
 * waiting view, the decider's queue as WaitingApprovals presets it.
 */
export async function financeEntries(args: LoaderArgs & { deps: MoneySearch }): Promise<void> {
  const s = await scope(args);
  // The screen reads nothing before this check; a direct link must not either.
  if (!canReadFinanceEntries(s.me?.role, s.me?.enabledModules)) return;
  const { status, direction, assetId, vehicle, search, supplier, category, recordedBy, view } = args.deps;
  const periodCode = args.deps.periodCode?.trim() ?? "";
  const evidence = args.deps.evidence === "MISSING" ? "MISSING" : undefined;
  const books = view === "books" && canReadFinance(s.me?.role, s.me?.enabledModules);
  const waiting = view === "waiting" && canApproveEntries(s.me?.role, s.me?.enabledModules);
  // An arrival already widened (`branch=all`) lists every branch; otherwise the shell's agency presets the queue.
  const queueBranch = args.deps.branch === "all" ? undefined : ambientBranchId(s.branch);
  await settle(
    ensure(s.client, financeSummaryQueryOptions(s.slug, ambientBranchId(s.branch))),
    ensureList(s.client,
      entriesQueryOptions(
        s.slug,
        scopedParams<UseEntriesParams>(
          {
            ...(status ? { status } : {}),
            ...(direction ? { direction } : {}),
            ...(periodCode ? { periodCode } : {}),
            ...searchWindow(args.deps),
            ...(evidence ? { evidence } : {}),
            ...(vehicle === "NONE" ? { vehicle: "NONE" as const } : assetId ? { assetId } : {}),
            ...(search ? { search } : {}),
            ...(supplier ? { supplier } : {}),
            ...(category ? { category } : {}),
            ...(recordedBy === "ME" ? { recordedBy: "ME" as const } : {}),
            ...(books ? { view: "books" as const } : {}),
            sort: "economicDate:desc",
          },
          s.branch,
        ),
      ),
    ),
    ensureList(s.client, assetsQueryOptions(s.slug, scopedParams({}, s.branch))),
    waiting &&
      ensureList(s.client,
        approvalsQueryOptions(s.slug, { ...(queueBranch === undefined ? {} : { branchId: queueBranch }), sort: "submittedAt:asc" }),
      ),
  );
}

/** Money › By supplier (#754): the month in the address, or this month in the workspace's calendar. */
export async function financeSupplierSpend(args: LoaderArgs & { deps: { month?: string | undefined } }): Promise<void> {
  const s = await scope(args);
  if (!canReadFinanceEntries(s.me?.role, s.me?.enabledModules)) return;
  const month = args.deps.month ?? workspaceMonth(s.me?.timezone ?? "Africa/Douala");
  await settle(ensure(s.client, supplierSpendQueryOptions(s.slug, month)));
}

/** Money › To settle (#891): the list its filters ask for, and the sums of every kind above it. */
export async function financeOwed(args: LoaderArgs & { deps: OwedParams & { branch?: "all" | undefined } }): Promise<void> {
  const s = await scope(args);
  if (!canReadOwedList(s.me?.role, s.me?.enabledModules)) return;
  const { kind, q, branch } = args.deps;
  const read = (params: OwedParams) =>
    ensureList(s.client, owedQueryOptions(s.slug, scopedParams(branch === "all" ? { ...params, branchId: ALL_BRANCHES } : params, s.branch)));
  await settle(read({ kind, q }), kind !== undefined && read({ q }));
}

/** Money › one accounting month (#890). */
export async function financePeriod(args: LoaderArgs & { params: { periodCode: string } }): Promise<void> {
  const s = await scope(args);
  if (!canManagePeriods(s.me?.role, s.me?.enabledModules)) return;
  await settle(ensure(s.client, periodQueryOptions(s.slug, args.params.periodCode)));
}
