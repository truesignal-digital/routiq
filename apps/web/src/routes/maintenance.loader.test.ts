import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { ModuleCode, Role } from "@routiq/contracts";
import { ALL_BRANCHES } from "../shell/branch-context.js";

const member = vi.hoisted(() => ({ role: "TECHNICIAN" as Role, enabledModules: ["CORE", "ASSETS", "MAINTENANCE", "FINANCE"] as ModuleCode[] }));

vi.mock("./scope.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./scope.js")>()),
  scope: async ({ context }: { context: { queryClient: QueryClient } }) => ({
    client: context.queryClient,
    slug: "transports-ngwa",
    me: { ...member },
    branch: ALL_BRANCHES,
  }),
}));

const { maintenanceOverview } = await import("./maintenance.loader.js");

async function reads(): Promise<string[]> {
  const queryClient = new QueryClient();
  const keys: string[] = [];
  const note = async ({ queryKey }: { queryKey: readonly unknown[] }) => {
    keys.push(queryKey.slice(2, 4).join("/"));
    return undefined as never;
  };
  vi.spyOn(queryClient, "ensureQueryData").mockImplementation(note as never);
  vi.spyOn(queryClient, "ensureInfiniteQueryData").mockImplementation(note as never);
  await maintenanceOverview({ context: { queryClient } });
  return keys;
}

afterEach(() => {
  member.role = "TECHNICIAN";
  member.enabledModules = ["CORE", "ASSETS", "MAINTENANCE", "FINANCE"];
});

it("reads a technician's balance and other work with the inbox, so nothing pushes the inbox down later", async () => {
  expect(await reads()).toEqual(expect.arrayContaining(["maintenance/inbox", "finance/owed", "finance/todo"]));
});

it("asks for no balance while Money is off, nor for whoever has another first page", async () => {
  member.enabledModules = ["CORE", "ASSETS", "MAINTENANCE"];
  expect(await reads()).not.toContain("finance/owed");
  member.enabledModules = ["CORE", "ASSETS", "MAINTENANCE", "FINANCE"];
  member.role = "DIRECTOR";
  const keys = await reads();
  expect(keys).not.toContain("finance/owed");
  expect(keys).not.toContain("finance/todo");
});
