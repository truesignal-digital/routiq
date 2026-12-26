import "dotenv/config";
import { MODULE_CODES, type MeResponse } from "@routiq/contracts";
import { eq, sql } from "drizzle-orm";
import Fastify from "fastify";
import { LocalSessionProvider } from "./auth/local.js";
import { makeRequireAuth, registerAuthRoutes } from "./auth/plugin.js";
import type { IdentityProvider } from "./auth/types.js";
import "./commands/register-asset.js";
import "./commands/add-or-renew-document.js";
import "./commands/warranties.js";
import "./commands/module-toggle.js";
import "./commands/update-approval-threshold.js";
import "./commands/update-approval-bands.js";
import "./commands/set-summary-schedule.js";
import "./commands/company-settings.js";
import "./commands/asset-lifecycle.js";
import "./commands/record-financial-entry.js";
import "./commands/entry-decisions.js";
import "./commands/period-commands.js";
import "./commands/reverse-entry.js";
import "./commands/register-person.js";
import "./commands/update-person.js";
import "./commands/create-branch.js";
import "./commands/branch-admin.js";
import "./commands/create-activity.js";
import "./commands/activity-legs.js";
import "./commands/substitute-asset.js";
import "./commands/activity-close.js";
import "./commands/planned-trips.js";
import "./commands/record-sheet.js";
import "./commands/provision-workspace.js";
import "./commands/appoint-director.js";
import "./commands/category.js";
import "./commands/set-template-preset.js";
import "./commands/members.js";
import "./commands/change-my-pin.js";
import "./commands/my-dashboards.js";
import "./commands/dashboard-layout.js";
import "./commands/person-login.js";
import "./commands/report-issue.js";
import "./commands/issue-decisions.js";
import "./commands/change-issue-severity.js";
import "./commands/take-issue.js";
import "./commands/report-repair-not-fixed.js";
import "./commands/work-orders.js";
import "./commands/work-order-decisions.js";
import "./commands/release-asset-to-service.js";
import "./commands/update-asset-details.js";
import "./commands/add-note.js";
import "./commands/acknowledge-note.js";
import "./commands/attach-evidence.js";
import "./commands/update-pending-entry.js";
import "./commands/suppliers.js";
import "./commands/acknowledge-approval-rules.js";
import "./commands/inventory-items.js";
import "./commands/stock-receipts.js";
import "./commands/opening-stock.js";
import "./commands/stock-issues.js";
import "./commands/stock-counts.js";
import "./commands/payments.js";
import "./commands/purchase-orders.js";
import "./commands/purchase-receipts.js";
import "./commands/transfer-orders.js";
import "./commands/start-import.js";
import "./commands/set-import-columns.js";
import "./commands/answer-import-questions.js";
import "./commands/correct-import-rows.js";
import "./commands/confirm-import.js";
import "./commands/discard-import.js";
import "./imports/documents.js";
import "./imports/expenses.js";
import "./imports/fuel.js";
import "./imports/people.js";
import "./imports/readings.js";
import "./imports/stock.js";
import "./imports/suppliers.js";
import "./imports/vehicles.js";
import { registerArtifactRoutes } from "./artifacts/routes.js";
import { listCommands } from "./commands/dispatcher.js";
import { commandPayloadHmacKey } from "./commands/payload-fingerprint.js";
import { registerCommandRoutes } from "./commands/routes.js";
import type { Db } from "./db/client.js";
import { branches, principals, workspaces } from "./db/schema.js";
import { enabledPresets } from "./templates/registry.js";
import type { ObjectStorage } from "./storage/types.js";
import { registerActivityReadRoutes } from "./reads/activities.js";
import { registerPlanningReadRoutes } from "./reads/planning.js";
import { registerAssetReadRoutes } from "./reads/assets.js";
import { registerAssetCodeReadRoutes } from "./reads/asset-codes.js";
import { registerAssetLookupReadRoutes } from "./reads/asset-lookup.js";
import { registerWarrantyReadRoutes } from "./reads/warranties.js";
import { registerDashboardReadRoutes } from "./reads/dashboard.js";
import { registerNavCountsReadRoutes } from "./reads/nav-counts.js";
import { registerFleetAttentionReadRoutes } from "./reads/fleet-attention.js";
import { registerFleetUsageReadRoutes } from "./reads/fleet-usage.js";
import { registerFinanceReadRoutes } from "./reads/finance.js";
import { registerFinanceOverviewReadRoutes } from "./reads/finance-overview.js";
import { registerFinancePeriodReadRoutes } from "./reads/finance-period.js";
import { registerFinanceSummaryReadRoutes } from "./reads/finance-summary.js";
import { registerFinanceTraceReadRoutes } from "./reads/finance-trace.js";
import { registerEntriesExportReadRoutes } from "./reads/entries-export/route.js";
import { registerMemberReadRoutes } from "./reads/members.js";
import { registerBranchReadRoutes } from "./reads/branches.js";
import { registerHistoryReadRoutes } from "./reads/history.js";
import { registerMaintenanceInboxReadRoutes } from "./reads/maintenance-inbox.js";
import { registerMaintenanceReadRoutes } from "./reads/maintenance.js";
import { registerApprovalChainReadRoutes } from "./reads/approval-chain.js";
import { registerNextStepReadRoutes } from "./reads/next-step.js";
import { registerApprovalThresholdsReadRoutes } from "./reads/approval-thresholds.js";
import { loadCompanyLogo, loadCompanyTheme, registerCompanySettingsReadRoutes } from "./reads/company-settings.js";
import { registerDashboardLayoutReadRoutes } from "./reads/dashboard-layout.js";
import { registerMyDashboardsReadRoutes } from "./reads/my-dashboards.js";
import { registerInventoryReadRoutes } from "./reads/inventory-items.js";
import { registerStockIssueReadRoutes, registerStockMovementReadRoutes } from "./reads/stock-movements.js";
import { registerStockCountReadRoutes } from "./reads/stock-counts.js";
import { registerStockOpenWorkReadRoutes } from "./reads/stock-open-work.js";
import { registerStockOverviewReadRoutes } from "./reads/stock-overview.js";
import { registerOwedReadRoutes } from "./reads/owed.js";
import { registerPurchaseOrderReadRoutes } from "./reads/purchase-orders.js";
import { registerTransferOrderReadRoutes } from "./reads/transfer-orders.js";
import { registerImportReadRoutes } from "./reads/imports.js";
import { registerSupplierReadRoutes } from "./reads/suppliers.js";
import { ANY_ROLE, defineRead, requireReadGates } from "./reads/define-read.js";
import { enabledModuleSet } from "./reads/read-gate.js";
import { workspaceTimezone } from "./reads/workspace-day.js";
import { registerTelemetryRoutes } from "./observability/telemetry.js";

export interface ServerDeps {
  db: Db;
  authDb: Db;
  identity?: IdentityProvider;
  storage?: ObjectStorage;
  logger?: boolean | object;
  /** The address people open the app at, as `publicOrigin` reads it. Absent, no code can be printed. */
  publicOrigin?: string | undefined;
  /** Above this many rows the entries export refuses; tests lower it. */
  entryExportRowLimit?: number;
}

export function buildServer({
  db,
  authDb,
  identity = new LocalSessionProvider(authDb),
  storage,
  logger = true,
  publicOrigin,
  entryExportRowLimit,
}: ServerDeps) {
  // Auto request-logging is off because Fastify's completion line binds reply.log
  // before routes can attach commandId/workspaceId (§8: both on every log line).
  const app = Fastify({ logger, disableRequestLogging: true });
  const requireAuth = makeRequireAuth(authDb, identity);
  // Before any route: a /v1 GET registered without defineRead fails the boot.
  requireReadGates(app);

  app.addHook("onReady", async () => {
    const result = await db.execute(sql`
      select rolsuper, rolbypassrls
      from pg_roles
      where rolname = current_user
    `);
    const role = result.rows[0] as
      | { rolsuper: boolean; rolbypassrls: boolean }
      | undefined;
    if (!role || role.rolsuper || role.rolbypassrls) {
      throw new Error(
        "runtime database role must be non-superuser without BYPASSRLS",
      );
    }

    // Checked at boot rather than on the first write: a box missing the key
    // would otherwise come up healthy and fail on the first command an
    // operator ran, which is the worst moment to discover a config gap.
    commandPayloadHmacKey();
  });

  // The web app reads this to split a journey into server and client time (ADR-0011).
  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("server-timing", `app;dur=${reply.elapsedTime.toFixed(1)}`);
    return payload;
  });

  app.addHook("onResponse", (req, reply, done) => {
    req.log.info({
      event: "request.completed",
      method: req.method,
      url: req.url,
      // The route template groups timings: /v1/finance/entries/:id, not one line per entry.
      route: req.routeOptions.url,
      statusCode: reply.statusCode,
      durationMs: reply.elapsedTime,
    });
    done();
  });

  app.get("/health", async () => {
    await db.execute(sql`select 1`);
    return { status: "ok" };
  });

  registerAuthRoutes(app, authDb);
  registerTelemetryRoutes(app, db, authDb, identity);
  registerCommandRoutes(app, db, requireAuth, storage);
  registerAssetReadRoutes(app, db, requireAuth);
  registerAssetCodeReadRoutes(app, db, requireAuth, publicOrigin);
  registerAssetLookupReadRoutes(app, db, requireAuth);
  registerWarrantyReadRoutes(app, db, requireAuth);
  registerFinanceReadRoutes(app, db, requireAuth);
  registerSupplierReadRoutes(app, db, requireAuth);
  registerFinanceSummaryReadRoutes(app, db, requireAuth);
  registerEntriesExportReadRoutes(app, db, requireAuth, entryExportRowLimit);
  registerFinanceOverviewReadRoutes(app, db, requireAuth);
  registerFinancePeriodReadRoutes(app, db, requireAuth);
  registerFinanceTraceReadRoutes(app, db, requireAuth);
  registerDashboardReadRoutes(app, db, requireAuth);
  registerNavCountsReadRoutes(app, db, requireAuth);
  registerFleetAttentionReadRoutes(app, db, requireAuth);
  registerFleetUsageReadRoutes(app, db, requireAuth);
  registerActivityReadRoutes(app, db, requireAuth);
  registerPlanningReadRoutes(app, db, requireAuth);
  registerMemberReadRoutes(app, db, requireAuth);
  registerBranchReadRoutes(app, db, requireAuth);
  registerHistoryReadRoutes(app, db, requireAuth);
  registerMaintenanceReadRoutes(app, db, requireAuth);
  registerMaintenanceInboxReadRoutes(app, db, requireAuth);
  registerApprovalChainReadRoutes(app, db, requireAuth);
  registerNextStepReadRoutes(app, db, requireAuth);
  registerApprovalThresholdsReadRoutes(app, db, requireAuth);
  registerCompanySettingsReadRoutes(app, db, requireAuth);
  registerMyDashboardsReadRoutes(app, db, requireAuth);
  registerDashboardLayoutReadRoutes(app, db, requireAuth);
  registerInventoryReadRoutes(app, db, requireAuth);
  registerStockMovementReadRoutes(app, db, requireAuth);
  registerStockIssueReadRoutes(app, db, requireAuth);
  registerStockCountReadRoutes(app, db, requireAuth);
  registerStockOverviewReadRoutes(app, db, requireAuth);
  registerStockOpenWorkReadRoutes(app, db, requireAuth);
  registerOwedReadRoutes(app, db, requireAuth);
  registerPurchaseOrderReadRoutes(app, db, requireAuth);
  registerTransferOrderReadRoutes(app, db, requireAuth);
  registerImportReadRoutes(app, db, requireAuth);
  if (storage) registerArtifactRoutes(app, db, storage, requireAuth);
  const readDeps = { db, requireAuth };
  defineRead(app, readDeps, { path: "/v1/me", module: "CORE", roles: ANY_ROLE, branchScope: "workspace" }, async ({ auth, read }) => {
    const { modules, presets, principal, workspace, timezone, logo, theme, companyBranches } = await read(async (tx) => ({
      // The read gate's rule, so the menu and the per-command check agree on
      // modules that are off until the vendor turns them on.
      modules: await enabledModuleSet(tx, auth.workspaceId),
      // Grandfather clause and ordering both live in the helper, so this set
      // and the dispatcher's per-command check can never disagree.
      presets: await enabledPresets(tx, auth.workspaceId),
      principal: await tx
        .select({ displayName: principals.displayName })
        .from(principals)
        .where(eq(principals.id, auth.principalId)),
      workspace: await tx
        .select({ name: workspaces.name })
        .from(workspaces)
        .where(eq(workspaces.id, auth.workspaceId)),
      timezone: await workspaceTimezone(tx, auth.workspaceId),
      logo: await loadCompanyLogo(tx, auth.workspaceId),
      theme: await loadCompanyTheme(tx, auth.workspaceId),
      companyBranches: await tx
        .select({ id: branches.id })
        .from(branches)
        .where(eq(branches.workspaceId, auth.workspaceId))
        .limit(2),
    }));
    const displayName = principal[0]?.displayName;
    const workspaceName = workspace[0]?.name;
    // The session just resolved both rows, so a miss is a broken invariant.
    if (displayName === undefined || workspaceName === undefined) {
      throw new Error("me: principal or workspace row missing for a verified session");
    }
    // The session id stays on the server: nothing in the app needs it.
    const { sessionId: _session, ...member } = auth;
    return {
      ...member,
      displayName,
      workspaceName,
      ...(logo === null ? {} : { companyLogo: logo }),
      ...(theme === null ? {} : { companyTheme: theme }),
      timezone,
      enabledModules: MODULE_CODES.filter((code) => modules.has(code)),
      enabledPresets: presets,
      ...(companyBranches.length === 1 ? { oneBranch: true as const } : {}),
    } satisfies MeResponse;
  });
  defineRead(app, readDeps, { path: "/v1/commands", module: "CORE", roles: ANY_ROLE, branchScope: "workspace" }, async () => ({
    commands: listCommands(),
  }));

  return app;
}

const isMain = process.argv[1]?.endsWith("server.ts") || process.argv[1]?.endsWith("server.js");
if (isMain) {
  const { initSentry } = await import("./observability/sentry.js");
  initSentry();
  const { authDb, db } = await import("./db/client.js");
  const { JOB_DEFINITIONS } = await import("./jobs/definitions.js");
  const { startJobsWithServer } = await import("./jobs/runner.js");
  const app = buildServer({ db, authDb });
  startJobsWithServer(app, { db, authDb }, JOB_DEFINITIONS);
  const port = Number(process.env["PORT"] ?? 3001);
  app.listen({ port, host: "0.0.0.0" }).catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
}
