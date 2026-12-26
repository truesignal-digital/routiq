import { z } from "zod";

/**
 * The app's ready-made themes (#889): each is a complete set of colours, light
 * and dark, in the web app's stylesheet. ROUTIQ is the look every company starts
 * with. A code already stored must keep its colours' name, so codes are only added.
 */
export const COMPANY_THEMES = ["ROUTIQ", "OCEAN", "FOREST", "PLUM"] as const;

export const companyTheme = /* @__PURE__ */ (() => z.enum(COMPANY_THEMES))();

export type CompanyTheme = (typeof COMPANY_THEMES)[number];
