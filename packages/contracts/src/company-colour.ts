import { z } from "zod";

/** How deep a company colour is drawn; the app holds the exact shades, so every hue stays readable. */
export const COMPANY_COLOUR_SHADES = ["DEEP", "STRONG", "SOFT"] as const;
export type CompanyColourShade = (typeof COMPANY_COLOUR_SHADES)[number];

/** Red marks what deletes, fails or runs late, so no company's buttons are red. Hues are OKLCH degrees. */
export const isRedHue = (hue: number): boolean => hue <= 38 || hue >= 355;

/**
 * The colour of the company's buttons, links and chosen items (#889), picked
 * from its logo. Only the hue and the shade travel: a free colour could make a
 * button nobody can read.
 */
export const companyColour = /* @__PURE__ */ (() =>
  z.strictObject({
    hue: z.number().int().min(0).max(359).refine((hue) => !isRedHue(hue), "red is kept for warnings"),
    shade: z.enum(COMPANY_COLOUR_SHADES),
  }))();

export type CompanyColour = z.infer<typeof companyColour>;
