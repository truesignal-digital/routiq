// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { afterEach, describe, expect, it } from "vitest";
import { sessionStore } from "./auth/store.js";
import { router as applicationRouter } from "./router.js";

const identity = { username: "router-test", workspaceSlug: "router-test" };

afterEach(() => {
  sessionStore.logout(identity);
  localStorage.clear();
});

async function open(path: string) {
  sessionStore.save({ ...identity, token: "router-test-token", expiresAt: "2099-01-01T00:00:00Z" });
  const router = createRouter({
    routeTree: applicationRouter.routeTree,
    // No retries: these tests check where a path lands, not the reads its loader starts.
    context: { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return router.state.location;
}

async function land(path: string): Promise<string> {
  return (await open(path)).pathname;
}

describe("the More page is gone (#316)", () => {
  it("sends /more to Home", async () => {
    expect(await land("/more")).toBe("/");
  });

  it.each(["/more/people", "/more/people/staff", "/more/people/access", "/more/company", "/my-settings"])(
    "keeps %s where it is",
    async (path) => {
      expect(await land(path)).toBe(path);
    },
  );
});

describe("Branches is a tab of Company settings (#895)", () => {
  it("opens it from the old address", async () => {
    const { pathname, search } = await open("/more/branches");
    expect({ pathname, search }).toEqual({ pathname: "/more/company", search: { tab: "branches" } });
  });
});

describe("People and Users are one page (#895)", () => {
  it.each([
    ["/more/persons", "/more/people/staff"],
    ["/more/users", "/more/people/access"],
  ])("the old address %s opens %s", async (path, tab) => {
    expect(await land(path)).toBe(tab);
  });
});
