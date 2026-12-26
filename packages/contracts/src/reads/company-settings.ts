import { z } from "zod";
import { CATEGORY_KINDS, EVIDENCE_POLICIES, PROFITABILITY_LAYERS } from "../commands/categories.js";
import { SUMMARY_SCHEDULES } from "../commands/set-summary-schedule.js";
import { companyLogo } from "../company-logo.js";
import { companyTheme } from "../company-theme.js";

/**
 * `GET /v1/company-settings`, Direction and the Administrators (#669, #889):
 * what the company is called, its logo, its theme, and the company-wide settings that
 * belong to no module.
 */
export const companySettingsResponse = /* @__PURE__ */ (() =>
  z.object({
    name: z.string().min(1),
    /** What members type to sign in to this company; ROUTIQ sets it. */
    slug: z.string().min(1),
    currency: z.string().min(1),
    timezone: z.string().min(1),
    /** Null while the company has none, and the app shows ROUTIQ's. */
    logo: companyLogo.nullable(),
    /** Null while nobody has chosen, and the app looks like ROUTIQ. */
    theme: companyTheme.nullable(),
    /** The schedule the Overviews follow; the default until Direction changes it. */
    summarySchedule: z.enum(SUMMARY_SCHEDULES),
    /** The envelope's `expectedVersion` for every company-settings command: 0 until the first change. */
    version: z.number().int().nonnegative(),
  }))();

export type CompanySettingsResponse = z.infer<typeof companySettingsResponse>;

/**
 * `GET /v1/company-settings/categories` (#356): every category of the company,
 * the inactive ones too, for the people who keep the lists. A form that offers
 * categories reads `GET /v1/categories`, which holds only the active ones.
 */
export const companyCategoriesResponse = /* @__PURE__ */ (() =>
  z.object({
    categories: z.array(
      z.object({
        id: z.uuid(),
        kind: z.enum(CATEGORY_KINDS),
        code: z.string().min(1),
        labelFr: z.string(),
        labelEn: z.string(),
        /** Financial kinds only: where the amount lands in a vehicle's result. */
        profitabilityLayer: z.enum(PROFITABILITY_LAYERS).nullable(),
        evidencePolicy: z.enum(EVIDENCE_POLICIES),
        active: z.boolean(),
        rowVersion: z.number().int().positive(),
      }),
    ),
  }))();

export type CompanyCategoriesResponse = z.infer<typeof companyCategoriesResponse>;
export type CompanyCategory = CompanyCategoriesResponse["categories"][number];
