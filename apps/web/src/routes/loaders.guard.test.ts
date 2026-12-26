// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { router } from "../router.js";

/**
 * Screens whose first view does not start its reads in a route loader yet, and
 * why. A new screen gets a loader (routes/<screen>.loader.ts, #496) or a line here.
 */
const NO_LOADER: Record<string, string> = {
  "/app/assets": "the Trucks page's frame reads nothing of its own; each tab's route loads its reads (#665)",
  "/app/activities": "the Trips page's frame reads nothing of its own; each tab's route loads its reads (#665)",
  "/app/finance": "the Money page's frame; its Entries tab loads its reads (#664)",
  "/app/stock": "the Stock page's frame reads nothing of its own; its Parts tab loads its reads (#753)",
  "/app/finance/approve": "not yet: #504",
  "/app/assets/documents": "not yet: #504",
  "/app/activities/planning": "not yet: #504",
  "/app/assets/$assetId/details": "the vehicle comes from its parent; the printed code sits below it and loads with the screen (#768)",
  "/app/more": "redirects to Home before it loads (#316)",
  "/app/finance/approvals": "redirects to the Money page's waiting view before it loads (#314)",
  "/app/forms": "reads nothing: the modules on and the member's role decide what it lists (#942)",
  "/app/forms/$form": "the list belongs to the form's module, which the router may not import, and starts its own reads (#942)",
  "/app/my-settings": "reads only the member and branches, which the shell loads",
  "/app/activities/$activityId": "not yet: #504",
  "/app/activities/record": "not yet: #504",
  "/app/assets/$assetId/documents": "not yet: #504",
  "/app/assets/$assetId/history": "not yet: #504",
  "/app/assets/$assetId/maintenance": "not yet: #504",
  "/app/assets/$assetId/money": "not yet: #504",
  "/app/assets/$assetId/trips": "not yet: #504",
  "/app/assets/import": "the reference and identity reads start with the screen; it opens from the list, where both are warm",
  "/app/assets/new": "not yet: #504",
  "/app/finance/entries/$entryId": "not yet: #504",
  "/app/finance/periods": "not yet: #504",
  "/app/finance/record": "not yet: #504",
  "/app/more/branches": "redirects to its tab of Company settings before it loads (#895)",
  "/app/more/company": "not yet: #504",
  "/app/more/people": "opens the first of its tabs, and reads nothing",
  "/app/more/people/access": "not yet: #504",
  "/app/more/people/staff": "not yet: #504",
  "/app/more/persons": "redirects to the People page's Staff tab before it loads (#895)",
  "/app/more/users": "redirects to the People page's App access tab before it loads (#895)",
};

it("every screen in the shell starts its reads in a route loader, or says why not", () => {
  const missing = Object.values(router.routesById)
    .filter((route) => route.id.startsWith("/app/"))
    .filter((route) => route.options.loader === undefined && NO_LOADER[route.id] === undefined)
    .map((route) => route.id)
    .sort();
  expect(missing).toEqual([]);
});

it("lists no screen that has a loader after all", () => {
  const stale = Object.keys(NO_LOADER).filter((id) => router.routesById[id as keyof typeof router.routesById]?.options.loader !== undefined);
  expect(stale).toEqual([]);
});

it("leaves a screen's reads to the screen while offline, so no navigation waits on the connection", () => {
  const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    const screens = Object.values(router.routesById).filter((route) => route.id.startsWith("/app/") && route.options.loader !== undefined);
    expect(screens.length).toBeGreaterThan(0);
    for (const route of screens) {
      const loader = route.options.loader as (args: unknown) => unknown;
      expect(loader({}), route.id).toBeUndefined();
    }
  } finally {
    onLine.mockRestore();
  }
});
