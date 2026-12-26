// @vitest-environment jsdom
import { createSubmission } from "@routiq/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../lib/query-client.js";
import { commandClient } from "./instance.js";

const TODO = ["ws", "acme", "finance", "todo", "by-vehicle"];
const ASSETS = ["ws", "acme", "assets"];

const reply = (status: number, body: unknown) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })),
  );

const isStale = (queryKey: readonly string[]) => queryClient.getQueryState(queryKey)?.isInvalidated;

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("commandClient", () => {
  it("refreshes the To do after a write of any module, and nothing else", async () => {
    queryClient.setQueryData(TODO, {});
    queryClient.setQueryData(ASSETS, {});
    reply(200, { commandId: "c1", recordId: "r1", rowVersion: 2, warnings: [], idempotentReplay: false });
    const result = await commandClient.submit(createSubmission("approve-work-order", 1, { workOrderId: "wo1" }));
    expect(result.ok).toBe(true);
    expect(isStale(TODO)).toBe(true);
    expect(isStale(ASSETS)).toBe(false);
  });

  it("leaves the To do alone when the write is refused", async () => {
    queryClient.setQueryData(TODO, {});
    reply(403, { error: { code: "ROLE_FORBIDDEN" } });
    const result = await commandClient.submit(createSubmission("approve-work-order", 1, { workOrderId: "wo1" }));
    expect(result.ok).toBe(false);
    expect(isStale(TODO)).toBe(false);
  });
});
