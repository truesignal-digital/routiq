import { OPEN_WORK_ORDER_STATUSES } from "@routiq/contracts";
import { inArray, sql, type SQL } from "drizzle-orm";
import { operationalIssues, workOrders } from "../db/schema.js";

/**
 * An open problem that no live work order covers: somebody still has to plan
 * its repair. The menu, the Maintenance page and its list count this one set.
 */
export const issueUnplannedSql: SQL<boolean> = sql<boolean>`(${operationalIssues.status} = 'OPEN' and not exists (
  select 1 from ${workOrders}
  where ${workOrders.workspaceId} = ${operationalIssues.workspaceId}
    and ${workOrders.issueId} = ${operationalIssues.id}
    and ${inArray(workOrders.status, [...OPEN_WORK_ORDER_STATUSES])}
))`;
