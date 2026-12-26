import { readFileSync } from "node:fs";
import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "../src/db/schema.js";

const script = readFileSync(new URL("./seed-demo.ts", import.meta.url), "utf8");
const reset = script.slice(script.indexOf("async function resetDemoWorkspace"));
const source = reset.slice(0, reset.indexOf("\n}\n"));

/** Missed before this test existed (#943). Nothing may be added. */
const MISSED = ["events"];

describe("seed-demo --reset", () => {
  it("names every table that holds a company's rows", () => {
    const cleared = (name: string) => source.includes(`.delete(schema.${name})`) || source.includes(`\n      schema.${name},\n`);
    const missed = Object.entries(schema).flatMap(([name, table]) =>
      is(table, PgTable) && "workspaceId" in getTableColumns(table) && !cleared(name) ? [getTableName(table)] : [],
    );
    expect(missed).toEqual(MISSED);
  });
});
