import { readFileSync } from "node:fs";
import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "../src/db/schema.js";

const source = readFileSync(new URL("./seed-demo.ts", import.meta.url), "utf8");

/** Missed before this test existed (#943). Nothing may be added. */
const MISSED = [
  "company_settings",
  "dashboards",
  "events",
  "purchase_orders",
  "purchase_order_revisions",
  "purchase_order_lines",
  "purchase_receipts",
  "purchase_receipt_lines",
  "purchase_receipt_refusals",
  "transfer_orders",
  "transfer_order_lines",
  "transfer_dispatch_lines",
  "transfer_confirmations",
  "transfer_confirmation_lines",
  "transfer_settlements",
];

describe("seed-demo --reset", () => {
  it("names every table that holds a company's rows", () => {
    const missed = Object.entries(schema).flatMap(([name, table]) =>
      is(table, PgTable) && "workspaceId" in getTableColumns(table) && !source.includes(`.delete(schema.${name})`) ? [getTableName(table)] : [],
    );
    expect(missed).toEqual(MISSED);
  });
});
