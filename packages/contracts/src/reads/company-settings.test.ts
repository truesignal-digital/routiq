import { describe, expect, it } from "vitest";
import { companySettingsResponse } from "./company-settings.js";

const settings = {
  name: "Transports Ngwa",
  slug: "ngwa",
  currency: "XAF",
  timezone: "Africa/Douala",
  logo: null,
  colour: null,
  summarySchedule: "MONDAY_AND_MONTH_START",
  version: 0,
};

describe("companySettingsResponse", () => {
  it("carries the company, its logo when it has one, the summary schedule and the version", () => {
    expect(companySettingsResponse.parse(settings)).toEqual(settings);
    const logo = { artifactId: "6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5b", width: 480, height: 96, ground: "LIGHT" };
    expect(companySettingsResponse.parse({ ...settings, logo }).logo).toEqual(logo);
  });

  it("refuses a schedule outside the list, a negative version and a logo without its size", () => {
    expect(companySettingsResponse.safeParse({ ...settings, summarySchedule: "DAILY" }).success).toBe(false);
    expect(companySettingsResponse.safeParse({ ...settings, version: -1 }).success).toBe(false);
    const logo = { artifactId: "6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5b" };
    expect(companySettingsResponse.safeParse({ ...settings, logo }).success).toBe(false);
  });
});
