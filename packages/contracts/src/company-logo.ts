import { z } from "zod";

/** The file kinds a company logo may be (#350, #889). No SVG: it can carry a script. */
export const COMPANY_LOGO_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const COMPANY_LOGO_MAX_BYTES = 2_000_000;

/** What `POST /v1/artifacts/finalize` is told when the upload is a logo, not evidence. */
export const COMPANY_LOGO_PURPOSE = "COMPANY_LOGO";

/**
 * What the logo reads on, measured from its pixels when it is uploaded: a dark
 * logo with no background needs a light plate in the dark theme (`LIGHT`), a
 * white one a dark plate in the light theme (`DARK`), and most need nothing.
 */
export const COMPANY_LOGO_GROUNDS = ["ANY", "LIGHT", "DARK"] as const;
export type CompanyLogoGround = (typeof COMPANY_LOGO_GROUNDS)[number];

/** The size travels with the logo, so the app keeps its place before the picture arrives. */
export const companyLogo = /* @__PURE__ */ (() =>
  z.object({
    artifactId: z.uuid(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    ground: z.enum(COMPANY_LOGO_GROUNDS),
  }))();

export type CompanyLogo = z.infer<typeof companyLogo>;
