import { categoriesQueryOptions } from "../categories/useCategories.js";
import {
  issueListParams,
  issuesQueryOptions,
  maintenanceInboxQueryOptions,
  maintenanceSummaryQueryOptions,
  workOrdersQueryOptions,
} from "../maintenance/useMaintenance.js";
import { issueViewParams, workOrderListParams, type IssueSearch, type WorkOrderSearch } from "../maintenance/status.js";
import { fleetUsageQueryOptions, PAGE_USAGE_RANGE } from "../overview/useFleetUsage.js";
import { ambientBranchId } from "../shell/branch-context.js";
import { scopedParams } from "../shell/branch-scope.js";
import { ensure, ensureList, scope, settle, type LoaderArgs } from "./scope.js";

/**
 * What MaintenanceScreen reads on every tab (#665): the summary behind the
 * Problems count and the Overview's tiles, every problem for the work-order
 * sheet, and the problem categories.
 */
export async function maintenance(args: LoaderArgs): Promise<void> {
  const { client, slug, branch } = await scope(args);
  await settle(
    ensure(client, maintenanceSummaryQueryOptions(slug, scopedParams({}, branch))),
    ensureList(client, issuesQueryOptions(slug, scopedParams(issueListParams({}), branch))),
    ensure(client, categoriesQueryOptions(slug, "ISSUE_TYPE")),
  );
}

/** The Overview's inbox (#885) and its days off the road (#668). Its To do depends on the reader's role, so the card asks. */
export async function maintenanceOverview(args: LoaderArgs): Promise<void> {
  const { client, slug, branch } = await scope(args);
  await settle(
    ensure(client, maintenanceInboxQueryOptions(slug, scopedParams({}, branch))),
    ensure(client, fleetUsageQueryOptions(slug, PAGE_USAGE_RANGE, ambientBranchId(branch))),
  );
}

/** The Problems tab under the view the URL names. */
export async function maintenanceProblems(args: LoaderArgs & { deps: IssueSearch }): Promise<void> {
  const { client, slug, branch } = await scope(args);
  await ensureList(client, issuesQueryOptions(slug, scopedParams(issueListParams(issueViewParams(args.deps)), branch)));
}

/** The Work orders tab under the view the URL names. */
export async function maintenanceWorkOrders(
  args: LoaderArgs & { deps: WorkOrderSearch },
): Promise<void> {
  const { client, slug, branch } = await scope(args);
  await ensureList(client, workOrdersQueryOptions(slug, scopedParams(workOrderListParams(args.deps), branch)));
}
