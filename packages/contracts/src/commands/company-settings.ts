import { z } from "zod";
import { companyTheme } from "../company-theme.js";
import { commandEnvelope } from "../envelope.js";

/**
 * The company's own name and logo (#889, #348, #350), as every screen shows
 * them. Each envelope's `expectedVersion` is the `version` the
 * company-settings read returned: 0 while the company changed nothing yet.
 */
export const COMPANY_NAME_MAX = 80;

export const updateCompanyDetailsPayload = z.strictObject({
  name: z.string().trim().min(1).max(COMPANY_NAME_MAX),
});

/** An upload of the caller's company, finalized as a logo; anything else is refused. */
export const setCompanyLogoPayload = z.strictObject({ artifactId: z.uuid() });

export const removeCompanyLogoPayload = z.strictObject({});

/** ROUTIQ is a choice like the others; only a company that never chose has none. */
export const setCompanyThemePayload = /* @__PURE__ */ (() => z.strictObject({ theme: companyTheme }))();

// Only the API and tests use the whole commands; the pure mark lets the web build drop them.
export const updateCompanyDetailsCommand = /* @__PURE__ */ (() =>
  z.strictObject({
    name: z.literal("update-company-details"),
    version: z.literal(1),
    envelope: commandEnvelope,
    payload: updateCompanyDetailsPayload,
  }))();

export const setCompanyLogoCommand = /* @__PURE__ */ (() =>
  z.strictObject({
    name: z.literal("set-company-logo"),
    version: z.literal(1),
    envelope: commandEnvelope,
    payload: setCompanyLogoPayload,
  }))();

export const removeCompanyLogoCommand = /* @__PURE__ */ (() =>
  z.strictObject({
    name: z.literal("remove-company-logo"),
    version: z.literal(1),
    envelope: commandEnvelope,
    payload: removeCompanyLogoPayload,
  }))();

export const setCompanyThemeCommand = /* @__PURE__ */ (() =>
  z.strictObject({
    name: z.literal("set-company-theme"),
    version: z.literal(1),
    envelope: commandEnvelope,
    payload: setCompanyThemePayload,
  }))();

export type UpdateCompanyDetailsPayload = z.infer<typeof updateCompanyDetailsPayload>;
export type SetCompanyLogoPayload = z.infer<typeof setCompanyLogoPayload>;
export type SetCompanyThemePayload = z.infer<typeof setCompanyThemePayload>;
export type RemoveCompanyLogoPayload = z.infer<typeof removeCompanyLogoPayload>;
