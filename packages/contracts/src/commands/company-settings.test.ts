import { describe, expect, it } from "vitest";
import {
  COMPANY_NAME_MAX,
  removeCompanyLogoPayload,
  setCompanyLogoPayload,
  setCompanyThemePayload,
  updateCompanyDetailsPayload,
} from "./company-settings.js";

describe("company settings payloads (#889)", () => {
  it("trims the name and refuses a blank or too long one", () => {
    expect(updateCompanyDetailsPayload.parse({ name: "  Transports Ngwa " })).toEqual({ name: "Transports Ngwa" });
    expect(updateCompanyDetailsPayload.safeParse({ name: "   " }).success).toBe(false);
    expect(updateCompanyDetailsPayload.safeParse({ name: "x".repeat(COMPANY_NAME_MAX) }).success).toBe(true);
    expect(updateCompanyDetailsPayload.safeParse({ name: "x".repeat(COMPANY_NAME_MAX + 1) }).success).toBe(false);
  });

  it("names a logo by its upload, never by an address", () => {
    expect(setCompanyLogoPayload.safeParse({ artifactId: "0b9c2f1e-6f7a-4c55-9a53-0a4c6f2f1d11" }).success).toBe(true);
    expect(setCompanyLogoPayload.safeParse({ artifactId: "https://example.com/logo.png" }).success).toBe(false);
  });

  it("takes one of the ready-made themes, ROUTIQ included, and no free colour", () => {
    for (const theme of ["ROUTIQ", "OCEAN", "FOREST", "PLUM"]) {
      expect(setCompanyThemePayload.safeParse({ theme }).success).toBe(true);
    }
    expect(setCompanyThemePayload.safeParse({ theme: "#0b6e4f" }).success).toBe(false);
  });

  it("refuses a company named by the client", () => {
    const workspaceId = "0b9c2f1e-6f7a-4c55-9a53-0a4c6f2f1d11";
    expect(updateCompanyDetailsPayload.safeParse({ name: "Ngwa", workspaceId }).success).toBe(false);
    expect(removeCompanyLogoPayload.safeParse({ workspaceId }).success).toBe(false);
  });
});
