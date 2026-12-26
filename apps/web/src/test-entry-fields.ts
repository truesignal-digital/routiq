/**
 * The entry fields the API added for the vehicle workspace (#44) and the
 * finance links (#87), at their "nothing known" values — for finance fixtures
 * that predate them.
 */
export const entryVehicleFields = {
  recordedBy: { principalId: null, displayName: null, scope: "WORKSPACE" as const },
  approval: null,
  evidence: { state: "NOT_SUPPLIED" as const, artifactCount: 0 },
  assetShareMinor: null,
  assetLinks: null,
  description: null,
  litres: null,
  litresAboveTank: null,
  assetCodes: [] as string[],
  vehicles: [] as { assetCode: string; registrationNumber: string | null }[],
  links: {
    activityId: null,
    activityNumber: null,
    workOrderId: null,
    workOrderAssetId: null,
    workOrderNumber: null,
    workOrderDescription: null,
  },
};
