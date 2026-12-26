import { describe, expect, it } from "vitest";
import { activityListQuery } from "./activities.js";
import { paymentListQuery } from "./owed.js";
import { purchaseDeliveryListQuery } from "./purchase-orders.js";
import { stockLedgerQuery } from "./stock-overview.js";
import { transferOrderListQuery } from "./transfer-orders.js";

describe("the lists the Forms page searches (#942)", () => {
  it.each([
    ["trips", activityListQuery],
    ["payments", paymentListQuery],
    ["deliveries", purchaseDeliveryListQuery],
    ["stock movements", stockLedgerQuery],
    ["transfers", transferOrderListQuery],
  ])("%s: search is optional, trimmed and bounded", (_, query) => {
    expect(query.parse({}).search).toBeUndefined();
    expect(query.parse({ search: "  42 " }).search).toBe("42");
    expect(query.safeParse({ search: "x".repeat(161) }).success).toBe(false);
  });
});
