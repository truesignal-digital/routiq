import type { CompanyCategory, CompanyLogo, CompanySettingsResponse } from "@routiq/contracts";

export const LOGO: CompanyLogo = {
  artifactId: "99999999-9999-4999-8999-999999999999",
  width: 640,
  height: 128,
  ground: "ANY",
};

export function companySettings(over: Partial<CompanySettingsResponse> = {}): CompanySettingsResponse {
  return {
    name: "Transports Ngwa",
    slug: "ngwa",
    currency: "XAF",
    timezone: "Africa/Douala",
    logo: null,
    colour: null,
    summarySchedule: "MONDAY",
    version: 7,
    ...over,
  };
}

export function category(over: Partial<CompanyCategory> & Pick<CompanyCategory, "kind" | "code">): CompanyCategory {
  return {
    id: crypto.randomUUID(),
    labelFr: over.code,
    labelEn: over.code,
    profitabilityLayer: null,
    evidencePolicy: "NO_RECEIPT_EXPECTED",
    active: true,
    rowVersion: 1,
    ...over,
  };
}
