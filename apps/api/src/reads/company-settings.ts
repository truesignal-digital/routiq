import {
  COMPANY_SETTINGS_ROLES,
  type CompanyCategoriesResponse,
  type CompanyColour,
  type CompanyLogo,
  type CompanySettingsResponse,
} from "@routiq/contracts";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import type { Db } from "../db/client.js";
import { categories, companySettings, sourceArtifacts, workspaces } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { defineRead } from "./define-read.js";
import { loadSummarySchedule } from "./overview-notice.js";
import { workspaceTimezone } from "./workspace-day.js";

/** The company's current logo, or null while the app shows ROUTIQ's. */
export async function loadCompanyLogo(tx: TenantTx, workspaceId: string): Promise<CompanyLogo | null> {
  const [row] = await tx
    .select({
      artifactId: sourceArtifacts.id,
      width: sourceArtifacts.imageWidth,
      height: sourceArtifacts.imageHeight,
      ground: sourceArtifacts.logoGround,
    })
    .from(companySettings)
    .innerJoin(
      sourceArtifacts,
      and(
        eq(sourceArtifacts.workspaceId, companySettings.workspaceId),
        eq(sourceArtifacts.id, companySettings.logoArtifactId),
      ),
    )
    .where(eq(companySettings.workspaceId, workspaceId));
  if (row === undefined || row.width === null || row.height === null || row.ground === null) return null;
  return { artifactId: row.artifactId, width: row.width, height: row.height, ground: row.ground };
}

/** The company's own colour, or null while the app keeps ROUTIQ's. */
export async function loadCompanyColour(tx: TenantTx, workspaceId: string): Promise<CompanyColour | null> {
  const [row] = await tx
    .select({ hue: companySettings.colourHue, shade: companySettings.colourShade })
    .from(companySettings)
    .where(eq(companySettings.workspaceId, workspaceId));
  if (row === undefined || row.hue === null || row.shade === null) return null;
  return { hue: row.hue, shade: row.shade };
}

/**
 * What the Company settings page shows (#669, #889). The Director's and the
 * Administrators', like the commands that change them (#711), whatever modules
 * are on; the whole workspace, so no branch narrows it.
 */
export function registerCompanySettingsReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  const gate = { module: "CORE", roles: COMPANY_SETTINGS_ROLES, branchScope: "workspace" } as const;

  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/company-settings", ...gate },
    async ({ auth, read }): Promise<CompanySettingsResponse> =>
      read(async (tx) => {
        const [workspace] = await tx
          .select({
            name: workspaces.name,
            slug: workspaces.slug,
            currency: workspaces.defaultCurrency,
          })
          .from(workspaces)
          .where(eq(workspaces.id, auth.workspaceId));
        if (workspace === undefined) throw new Error("company settings: workspace row missing for a verified session");
        const { schedule, version } = await loadSummarySchedule(tx, auth.workspaceId);
        return {
          ...workspace,
          timezone: await workspaceTimezone(tx, auth.workspaceId),
          logo: await loadCompanyLogo(tx, auth.workspaceId),
          colour: await loadCompanyColour(tx, auth.workspaceId),
          summarySchedule: schedule,
          version,
        };
      }),
  );

  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/company-settings/categories", ...gate },
    async ({ auth, read }): Promise<CompanyCategoriesResponse> =>
      read(async (tx) => ({
        categories: await tx
          .select({
            id: categories.id,
            kind: categories.kind,
            code: categories.code,
            labelFr: categories.labelFr,
            labelEn: categories.labelEn,
            profitabilityLayer: categories.profitabilityLayer,
            evidencePolicy: categories.evidencePolicy,
            active: categories.active,
            rowVersion: categories.rowVersion,
          })
          .from(categories)
          .where(eq(categories.workspaceId, auth.workspaceId))
          .orderBy(asc(categories.kind), asc(categories.code)),
      })),
  );
}
