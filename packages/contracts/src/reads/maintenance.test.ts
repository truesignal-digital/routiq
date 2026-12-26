import { describe, expect, it } from "vitest";
import {
  WORK_ORDER_EVENT_KINDS,
  issueListItem,
  issueListResponse,
  maintenanceSummary,
  workOrderDetail,
  workOrderListItem,
  workOrderListQuery,
  workOrderListResponse,
} from "./maintenance.js";

const asset = {
  id: "9c1f2b3a-4d5e-4f60-8a71-2b3c4d5e6f70",
  assetCode: "TRK-001",
  registrationNumber: "LT-4412-AB",
};

const branch = {
  id: "1a2b3c4d-5e6f-4071-8293-a4b5c6d7e8f9",
  code: "DLA",
  name: "Douala",
};

const listItem = {
  id: "5f4e3d2c-1b0a-4998-8776-655443322110",
  number: 7,
  status: "APPROVED",
  description: "Remplacement de la pompe à eau",
  asset,
  branch,
  expectedCostMinor: 60_000,
  actualCostMinor: null,
  declaredCostMinor: null,
  costOutcome: null,
  costToCome: null,
  currency: "XAF",
  issue: {
    id: "aabbccdd-1122-4334-8556-677889900aab",
    number: 3,
    safetyCritical: true,
    offRoad: { since: "2026-08-12T08:15:00.000Z", until: null },
    taken: true,
  },
  createdAt: "2026-08-12T09:00:00.000Z",
  completedAt: null,
  cancelledAt: null,
  rejectedAt: null,
  rejectReason: null,
  rejectedBy: null,
  completionRejectReason: null,
  sentBack: null,
  rowVersion: 1,
  createdBy: {
    principalId: "0b8a4c1e-6f2d-4e3a-9c5b-7d1e2f3a4b5c",
    displayName: "Hervé",
    scope: "WORKSPACE",
  },
  takenBy: {
    principalId: "0b8a4c1e-6f2d-4e3a-9c5b-7d1e2f3a4b5c",
    displayName: "Hervé",
    scope: "WORKSPACE",
  },
  completedBy: null,
};

describe("work order list contract", () => {
  it("accepts an approved order whose costs are not yet declared", () => {
    expect(workOrderListItem.parse(listItem)).toEqual(listItem);
  });

  it("carries the server's number, or null before the server has one, never zero or a fraction (#608)", () => {
    expect(workOrderListItem.parse({ ...listItem, number: null }).number).toBeNull();
    expect(workOrderListItem.safeParse({ ...listItem, number: 0 }).success).toBe(false);
    expect(workOrderListItem.safeParse({ ...listItem, number: 1.5 }).success).toBe(false);
    const { number: _number, ...unnumbered } = listItem;
    expect(workOrderListItem.safeParse(unnumbered).success).toBe(false);
  });

  it("accepts a preventive order with no linked signalement", () => {
    const preventive = { ...listItem, issue: null };
    expect(workOrderListItem.parse(preventive)).toEqual(preventive);
  });

  it("rejects a status outside the workflow", () => {
    expect(
      workOrderListItem.safeParse({ ...listItem, status: "DONE" }).success,
    ).toBe(false);
  });

  it("rejects the pre-#28 status names — no OPEN, PENDING_CLOSE or CLOSED on the wire", () => {
    for (const legacy of ["OPEN", "PENDING_CLOSE", "CLOSED", "DRAFT", "IN_PROGRESS"]) {
      expect(
        workOrderListItem.safeParse({ ...listItem, status: legacy }).success,
        legacy,
      ).toBe(false);
    }
  });

  it("rejects a currency that is not a 3-letter code", () => {
    expect(
      workOrderListItem.safeParse({ ...listItem, currency: "XAFF" }).success,
    ).toBe(false);
  });

  it("keeps money in whole minor units — XAF has no cents to lose", () => {
    expect(
      workOrderListItem.safeParse({ ...listItem, actualCostMinor: 1250.5 })
        .success,
    ).toBe(false);
  });

  it("carries a v1 close's typed amount apart from the derived actual cost", () => {
    const legacy = {
      ...listItem,
      status: "COMPLETED",
      actualCostMinor: 0,
      declaredCostMinor: 50_000,
      completedAt: "2026-09-30T10:00:00.000Z",
    };
    expect(workOrderListItem.parse(legacy)).toEqual(legacy);
  });

  it("names the close's cost outcome from the closed set", () => {
    expect(
      workOrderListItem.safeParse({ ...listItem, costOutcome: "INVOICE_PENDING" }).success,
    ).toBe(true);
    expect(workOrderListItem.safeParse({ ...listItem, costOutcome: "LATER" }).success).toBe(
      false,
    );
  });

  it("says why a completed order's cost is still to come, from the closed set (#82)", () => {
    const completed = { ...listItem, status: "COMPLETED", completedAt: "2026-09-30T10:00:00.000Z" };
    const accepts = (costToCome: unknown) =>
      workOrderListItem.safeParse({ ...completed, costToCome }).success;
    expect(accepts({ reason: "INVOICE_PENDING", awaitingApproval: false })).toBe(true);
    expect(
      accepts({
        reason: "DECLARED_NOT_RECORDED",
        declaredCostMinor: 50_000,
        recordedCostMinor: 0,
        awaitingApproval: true,
      }),
    ).toBe(true);
    // The declared variant always carries both amounts.
    expect(accepts({ reason: "DECLARED_NOT_RECORDED", awaitingApproval: false })).toBe(false);
    expect(accepts({ reason: "LATER", awaitingApproval: false })).toBe(false);
  });

  it("wraps rows under `items` with a keyset cursor", () => {
    expect(
      workOrderListResponse.parse({ items: [listItem], nextCursor: null }),
    ).toEqual({ items: [listItem], nextCursor: null });
  });
});

describe("work order list query contract", () => {
  it("defaults the page size and leaves the filters unset", () => {
    const parsed = workOrderListQuery.parse({});
    expect(parsed.limit).toBe(50);
    expect(parsed.status).toBeUndefined();
    expect(parsed.branchId).toBeUndefined();
    expect(parsed.assetId).toBeUndefined();
  });

  it("accepts a status chip and a branch lens together", () => {
    expect(
      workOrderListQuery.parse({
        status: "COMPLETION_SUBMITTED",
        branchId: branch.id,
      }),
    ).toMatchObject({ status: "COMPLETION_SUBMITTED", branchId: branch.id });
  });

  it("refuses a sort — the queue's order is not a client choice", () => {
    expect(workOrderListQuery.safeParse({ sort: "createdAt:asc" }).success).toBe(
      false,
    );
  });

  it("rejects an unparseable status", () => {
    expect(workOrderListQuery.safeParse({ status: "ANNULE" }).success).toBe(false);
  });

  it("reads open as a boolean, combinable with a status", () => {
    expect(workOrderListQuery.parse({ open: "true" }).open).toBe(true);
    expect(workOrderListQuery.parse({ open: "false", status: "COMPLETED" })).toMatchObject({
      open: false,
      status: "COMPLETED",
    });
    expect(workOrderListQuery.parse({}).open).toBeUndefined();
    expect(workOrderListQuery.safeParse({ open: "yes" }).success).toBe(false);
  });
});

describe("maintenance summary contract", () => {
  const summary = {
    openIssues: 2,
    unplannedIssues: 1,
    unplannedSafetyCritical: 1,
    grounded: 1,
    firstGrounded: { assetId: asset.id, assetCode: "VH002", since: "2026-10-01T08:00:00.000Z" },
    approvedWorkOrders: 1,
    openWorkOrders: 3,
    waitingApproval: 1,
    waitingCompletion: 1,
    averageRepairDays: 2.5,
    repairsCounted: 3,
    repairWindowDays: 90,
    repairCost: { amountMinor: 100_000, currency: "XAF", workOrders: 2 },
    notice: { today: "2026-10-09", schedule: "MONDAY_AND_MONTH_START", scheduledOn: "2026-10-05", scheduledToday: null, changes: [] },
  };

  it("accepts the overview, with the cost withheld as null", () => {
    expect(maintenanceSummary.parse(summary)).toEqual(summary);
    const withheld = { ...summary, firstGrounded: null, repairCost: null };
    expect(maintenanceSummary.parse(withheld)).toEqual(withheld);
  });

  it("refuses a cost in a malformed currency or a fractional amount", () => {
    expect(
      maintenanceSummary.safeParse({ ...summary, repairCost: { ...summary.repairCost, currency: "XA" } }).success,
    ).toBe(false);
    expect(
      maintenanceSummary.safeParse({ ...summary, repairCost: { ...summary.repairCost, amountMinor: 1.5 } }).success,
    ).toBe(false);
  });
});

describe("work order detail contract", () => {
  const detail = {
    ...listItem,
    status: "COMPLETED",
    actualCostMinor: 58_000,
    costOutcome: "LINES",
    completedAt: "2026-08-13T16:30:00.000Z",
    summary: "Pompe remplacée, circuit purgé",
    cancelReason: null,
    completionRejectReason: null,
    resolveLinkedIssue: true,
    createdByCommandId: "cc11dd22-ee33-4f44-8055-667788990011",
    chronologie: [
      {
        eventId: "11112222-3333-4444-8555-666677778888",
        kind: "work_order.created",
        occurredAt: "2026-08-12T09:00:00.000Z",
        note: null,
        noteCode: null,
        actor: {
          principalId: "22223333-4444-4555-8666-777788889999",
          displayName: "Awa Njoya",
          scope: "WORKSPACE",
        },
      },
      {
        eventId: "33334444-5555-4666-8777-888899990000",
        kind: "work_order.completed",
        occurredAt: "2026-08-13T16:30:00.000Z",
        note: "Facture conforme",
        noteCode: null,
        actor: { principalId: null, displayName: null, scope: "PLATFORM" },
      },
    ],
    costLines: [
      {
        postingId: "44445555-6666-4777-8888-999900001111",
        entryId: "55556666-7777-4888-8999-000011112222",
        entryNumber: "EXP-DLA-2026-0007",
        description: "Pièces et main-d'œuvre",
        amountMinor: 58_000,
        currency: "XAF",
        economicDate: "2026-08-13",
        entryStatus: "POSTED",
      },
    ],
    pendingCostLines: [
      {
        postingId: "66667777-8888-4999-8000-111122223333",
        entryId: "77778888-9999-4000-8111-222233334444",
        entryNumber: "EXP-DLA-2026-0009",
        description: "Facture fournisseur",
        amountMinor: 12_000,
        currency: "XAF",
        economicDate: "2026-08-13",
        entryStatus: "SUBMITTED",
      },
    ],
    refusedCostLines: [
      {
        postingId: "88889999-0000-4111-8222-333344445555",
        entryId: "99990000-1111-4222-8333-444455556666",
        entryNumber: "EXP-DLA-2026-0008",
        description: "Embrayage complet",
        amountMinor: 140_000,
        currency: "XAF",
        economicDate: "2026-08-13",
        entryStatus: "REJECTED",
        reason: "Facture illisible",
        rejectedBy: {
          principalId: "22223333-4444-4555-8666-777788889999",
          displayName: "Awa Njoya",
          scope: "WORKSPACE",
        },
        rejectedAt: "2026-08-14T08:00:00.000Z",
      },
    ],
    otherBranchesCostMinor: 0,
  };

  it("accepts a completed order with its timeline and its costs", () => {
    expect(workOrderDetail.parse(detail)).toEqual(detail);
  });

  it("accepts an event kind outside the known vocabulary", () => {
    const unknownKind = {
      ...detail,
      chronologie: [
        { ...detail.chronologie[0]!, kind: "work_order.reopened" },
      ],
    };
    expect(workOrderDetail.parse(unknownKind).chronologie[0]?.kind).toBe(
      "work_order.reopened",
    );
  });

  it("names every kind the maintenance commands write", () => {
    for (const kind of [
      "work_order.created",
      "work_order.submitted",
      "work_order.approved",
      "work_order.rejected",
      "work_order.completion_submitted",
      "work_order.completed",
      "work_order.completion_approved",
      "work_order.completion_rejected",
      "work_order.cancelled",
      "work_order.asset_released",
      // Legacy vocabulary still in any trail written before #28.
      "work_order.closure_approved",
    ]) {
      expect(WORK_ORDER_EVENT_KINDS, kind).toContain(kind);
    }
    expect(new Set(WORK_ORDER_EVENT_KINDS).size).toBe(
      WORK_ORDER_EVENT_KINDS.length,
    );
  });

  it("keeps cost lines signed so a reversal subtracts", () => {
    const reversed = {
      ...detail,
      costLines: [{ ...detail.costLines[0]!, amountMinor: -58_000 }],
    };
    expect(workOrderDetail.parse(reversed).costLines?.[0]?.amountMinor).toBe(
      -58_000,
    );
  });

  it("keeps a pending cost out of the posted set", () => {
    expect(
      workOrderDetail.safeParse({
        ...detail,
        costLines: [{ ...detail.costLines[0]!, entryStatus: "SUBMITTED" }],
      }).success,
    ).toBe(false);
    expect(
      workOrderDetail.safeParse({
        ...detail,
        pendingCostLines: [{ ...detail.pendingCostLines[0]!, entryStatus: "POSTED" }],
      }).success,
    ).toBe(false);
  });

  it("keeps a refused spend apart from the costs, and only a refused one", () => {
    const refused = detail.refusedCostLines[0]!;
    expect(workOrderDetail.safeParse({ ...detail, costLines: [refused] }).success).toBe(false);
    expect(workOrderDetail.safeParse({ ...detail, pendingCostLines: [refused] }).success).toBe(false);
    expect(
      workOrderDetail.safeParse({ ...detail, refusedCostLines: [{ ...refused, entryStatus: "POSTED" }] }).success,
    ).toBe(false);
  });

  it("withholds every amount from a reader without work-order costs (#390)", () => {
    const withheld = {
      ...detail,
      expectedCostMinor: null,
      actualCostMinor: null,
      declaredCostMinor: null,
      costLines: null,
      pendingCostLines: null,
      refusedCostLines: null,
      otherBranchesCostMinor: null,
    };
    expect(workOrderDetail.parse(withheld)).toEqual(withheld);
  });

  it("carries what other branches booked as one signed sum (#643)", () => {
    expect(workOrderDetail.parse({ ...detail, otherBranchesCostMinor: 12_000 }).otherBranchesCostMinor).toBe(12_000);
    expect(workOrderDetail.safeParse({ ...detail, otherBranchesCostMinor: 1.5 }).success).toBe(false);
  });

  it("rejects a detail missing its chronologie", () => {
    const { chronologie: _chronologie, ...withoutTimeline } = detail;
    expect(workOrderDetail.safeParse(withoutTimeline).success).toBe(false);
  });
});

describe("issue list contract", () => {
  const issue = {
    id: "aabbccdd-1122-4334-8556-677889900aab",
    number: 3,
    asset,
    branch,
    description: "Fuite de liquide de frein",
    safetyCritical: true,
    category: "BRAKES",
    reportedAt: "2026-08-12T08:15:00.000Z",
    reportedBy: listItem.createdBy,
    takenBy: null,
    takenAt: null,
    offRoad: { since: "2026-08-12T08:15:00.000Z", until: null },
    status: "OPEN",
    resolvedAt: null,
    resolutionNote: null,
    dismissedAt: null,
    dismissReason: null,
    closedBy: null,
    sentBack: null,
    workOrders: [{ id: listItem.id, number: 7, status: "APPROVED", sentBack: false, completedBy: null }],
    assetUnavailable: true,
    rowVersion: 1,
  };

  it("accepts a grounded safety-critical signalement", () => {
    expect(issueListItem.parse(issue)).toEqual(issue);
  });

  it("accepts an uncategorised signalement with no work order yet", () => {
    const bare = {
      ...issue,
      category: null,
      workOrders: [],
      safetyCritical: false,
      assetUnavailable: false,
    };
    expect(issueListItem.parse(bare)).toEqual(bare);
  });

  it("accepts a dismissed signalement with its reason", () => {
    const dismissed = {
      ...issue,
      status: "DISMISSED",
      dismissedAt: "2026-08-12T10:00:00.000Z",
      dismissReason: "Signalé par erreur",
    };
    expect(issueListItem.parse(dismissed)).toEqual(dismissed);
  });

  it("rejects an issue status outside OPEN/RESOLVED/DISMISSED", () => {
    expect(issueListItem.safeParse({ ...issue, status: "TRIAGED" }).success).toBe(
      false,
    );
  });

  it("requires the availability flag — an absent one must not read as available", () => {
    const { assetUnavailable: _flag, ...withoutFlag } = issue;
    expect(issueListItem.safeParse(withoutFlag).success).toBe(false);
  });

  it("rejects a linked work order with an unknown status", () => {
    expect(
      issueListItem.safeParse({
        ...issue,
        workOrders: [{ id: listItem.id, status: "ARCHIVED" }],
      }).success,
    ).toBe(false);
  });

  it("wraps rows under `items` with a keyset cursor", () => {
    expect(issueListResponse.parse({ items: [issue], nextCursor: null })).toEqual(
      { items: [issue], nextCursor: null },
    );
  });
});
