import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModuleCode, PlacedCard, Role } from "@routiq/contracts";
import { dashboardLayoutQueryOptions } from "../dashboard/useDashboardLayout.js";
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

/** The query keys a loader asked the cache for; nothing is fetched. `arranged` is the reader's own Dashboard. */
async function keysOf(
  run: (args: { context: { queryClient: QueryClient } }) => Promise<void>,
  arranged?: PlacedCard[],
): Promise<string[]> {
  const queryClient = new QueryClient();
  if (arranged !== undefined) {
    queryClient.setQueryData(dashboardLayoutQueryOptions("transports-ngwa", undefined).queryKey, { cards: arranged, version: 1 });
  }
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
  // Home's reads that wait for another one start after its loader has returned.
  await new Promise((resolve) => setTimeout(resolve));
  return keys;
}

afterEach(() => {
  member.role = "DIRECTOR";
  member.enabledModules = ["CORE", "ASSETS", "FINANCE"];
});

describe("Home's loaders (#496, #666)", () => {
  it("start the Dashboard's reads for the range in the address, and not Home's own", async () => {
    expect(await keysOf((args) => dashboardOverview({ ...args, deps: { range: "3-months" } }))).toEqual([
      "dashboards/layout/undefined",
      "finance/overview/THREE_MONTHS/ALL",
      "finance/todo/by-vehicle/all",
      "dashboards/mine",
      "assets/overview/{}",
      "assets/usage/THREE_MONTHS/ALL",
    ]);
    expect(await keysOf(home)).toEqual([]);
  });

  it("read for a card only when the reader arranged it", async () => {
    const read = (arranged: PlacedCard[]) => keysOf((args) => dashboardOverview({ ...args, deps: {} }), arranged);
    const plain = await read([{ card: "result", side: "LEFT" }]);
    expect(plain).not.toContain("assets/overview/{}");
    expect(plain).not.toContain("coming-up/14");
    expect(await read([{ card: "comingUp", side: "LEFT" }])).toContain("coming-up/14");
  });

  it("read nothing for a card the company's modules do not have, even one arranged before", async () => {
    member.enabledModules = ["CORE", "FINANCE"];
    const keys = await keysOf((args) => dashboardOverview({ ...args, deps: {} }), [
      { card: "fleet", side: "LEFT" },
      { card: "trucks", side: "RIGHT" },
    ]);
    expect(keys.filter((key) => key.startsWith("assets") || key.includes("usage"))).toEqual([]);
  });

  it("never ask for an arrangement from who has no company Dashboard", async () => {
    for (const role of ["CASHIER", "DRIVER", "TECHNICIAN"] as const) {
      member.role = role;
      const keys = await keysOf((args) => dashboardOverview({ ...args, deps: {} }));
      expect(keys.filter((key) => key.startsWith("dashboards"))).toEqual([]);
    }
  });

  it("start what falls due next only for a dashboard the reader arranged", async () => {
    expect(await keysOf((args) => dashboardOverview({ ...args, deps: { dashboard: "d1" } }))).toContain("coming-up/14");
  });

  it("start the money read on the profit pages, and To do with what falls due next", async () => {
    expect(await keysOf((args) => dashboardMoney({ ...args, deps: {} }))).toEqual(["finance/overview/THIS_MONTH/ALL"]);
    expect(await keysOf(dashboardTodo)).toEqual(["finance/todo/by-vehicle/all", "coming-up/14"]);
  });

  it("start a cashier's own entries and what waits at the cash desk, and none of the company's reads", async () => {
    member.role = "CASHIER";
    const keys = await keysOf((args) => dashboardOverview({ ...args, deps: {} }));
    // Refused, without a receipt, and all of them: one read a card.
    expect(keys.filter((key) => key.startsWith("finance/entries"))).toHaveLength(3);
    expect(keys.filter((key) => !key.startsWith("finance/entries"))).toEqual(["finance/todo/by-vehicle/all"]);
    expect(await keysOf(home)).toEqual([]);
    // Their To do page is the same list, without what falls due next on the vehicles.
    expect(await keysOf(dashboardTodo)).toEqual(["finance/todo/by-vehicle/all"]);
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
