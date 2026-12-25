import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModuleCode, Role } from "@routiq/contracts";
import { ALL_BRANCHES } from "../shell/branch-context.js";

const member = vi.hoisted(() => ({ role: "DIRECTOR" as Role, enabledModules: ["CORE", "ASSETS", "FINANCE"] as ModuleCode[] }));

vi.mock("./scope.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./scope.js")>();
  return {
    ...actual,
    scope: async ({ context }: { context: { queryClient: QueryClient } }) => ({
      client: context.queryClient,
      slug: "transports-ngwa",
      me: { role: member.role, enabledModules: member.enabledModules },
      branch: ALL_BRANCHES,
    }),
  };
});

const { dashboardMoney, dashboardOverview, dashboardTodo, home } = await import("./home.loader.js");

/** The query keys a loader asked the cache for; nothing is fetched. */
async function keysOf(run: (args: { context: { queryClient: QueryClient } }) => Promise<void>): Promise<string[]> {
  const queryClient = new QueryClient();
  const keys: string[] = [];
  vi.spyOn(queryClient, "ensureQueryData").mockImplementation(async (options) => {
    keys.push((options.queryKey as unknown[]).slice(2).map((part) => (typeof part === "object" ? JSON.stringify(part) : String(part))).join("/"));
    return undefined;
  });
  vi.spyOn(queryClient, "ensureInfiniteQueryData").mockImplementation(async (options) => {
    keys.push((options.queryKey as unknown[]).slice(2, 4).join("/"));
    return undefined as never;
  });
  await run({ context: { queryClient } });
  return keys;
}

afterEach(() => {
  member.role = "DIRECTOR";
  member.enabledModules = ["CORE", "ASSETS", "FINANCE"];
});

describe("Home's loaders (#496, #666)", () => {
  it("start the Dashboard's reads for the range in the address, and not Home's own", async () => {
    expect(await keysOf((args) => dashboardOverview({ ...args, deps: { range: "3-months" } }))).toEqual([
      "finance/overview/THREE_MONTHS/ALL",
      "finance/todo/by-vehicle/all",
      "dashboards/mine",
      "assets/overview/{}",
    ]);
    expect(await keysOf(home)).toEqual([]);
  });

  it("start what falls due next only for a dashboard the reader arranged", async () => {
    expect(await keysOf((args) => dashboardOverview({ ...args, deps: { dashboard: "d1" } }))).toContain("coming-up/14");
  });

  it("start the money read on the profit pages, and To do with what falls due next", async () => {
    expect(await keysOf((args) => dashboardMoney({ ...args, deps: {} }))).toEqual(["finance/overview/THIS_MONTH/ALL"]);
    expect(await keysOf(dashboardTodo)).toEqual(["finance/todo/by-vehicle/all", "coming-up/14"]);
  });

  it("start a cashier's own entries, and none of the company's reads", async () => {
    member.role = "CASHIER";
    const keys = await keysOf((args) => dashboardOverview({ ...args, deps: {} }));
    // Refused, without a receipt, and all of them: one read a card.
    expect(keys).toHaveLength(3);
    expect(keys.every((key) => key.startsWith("finance/entries"))).toBe(true);
    expect(await keysOf(home)).toEqual([]);
    expect(await keysOf(dashboardTodo)).toEqual([]);
  });

  it("start a driver's own trips only when the company records trips", async () => {
    member.role = "DRIVER";
    const tripReads = async () =>
      (await keysOf((args) => dashboardOverview({ ...args, deps: {} }))).filter((key) => key.startsWith("activities"));
    expect(await tripReads()).toEqual([]);
    member.enabledModules = ["CORE", "ASSETS", "FINANCE", "ACTIVITIES"];
    expect(await tripReads()).toHaveLength(1);
  });

  it("start the fleet's counts for who reads no money", async () => {
    member.enabledModules = ["CORE", "ASSETS"];
    expect(await keysOf(home)).toContain("dashboard/90/ALL");
    expect(await keysOf((args) => dashboardOverview({ ...args, deps: {} }))).toEqual([]);
  });
});
