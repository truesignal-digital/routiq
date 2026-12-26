import type { DriveScript } from "../browser.js";
import { describe, named, pageNow, readShifts, total } from "../shifts.js";
import { sidebarPaths, tapText, tapTo } from "../tap.js";

/**
 * Nothing in the sidebar, header, notices or page moves once it is drawn
 * (#494). Every API read is held for HOLD_MS, so data always arrives after the
 * first paint, as it does on a slow phone. At a phone and a desktop width the
 * flow reloads Home, taps each sidebar row and opens a vehicle from the list,
 * and fails, naming region and phase, on any shift in a named region.
 *
 * Home's board (#883) is measured at 360 px as well, and twice: as a device
 * that never drew it, whose cards have only their usual heights, then
 * reloaded. The whole page has a limit there too, named regions or not.
 * Run: pnpm verify drive flow:no-shift --role director, then --role cashier, then --role technician,
 * whose first page is Maintenance
 */
export const HOLD_MS = 1_500;

/** Shifts can land after the requests settle (an image, a font, a late effect). */
const LINGER_MS = 1_000;

/** How far Home may move in all. */
const HOME_LIMIT = 0.05;

/** What the first page remembers of its shape (`dashboard/page-memory.ts`). */
const PAGE_MEMORY = "routiq.dashboard.v1";

const VIEWPORTS = [
  { width: 360, height: 800, homeOnly: true },
  { width: 390, height: 844, homeOnly: false },
  { width: 1280, height: 800, homeOnly: false },
] as const;

/** A row whose address opens the first tab the person may see. */
const LANDS_ON: Readonly<Record<string, string>> = { "/more/people": "/more/people/staff" };
/** The workshop does not see what the store is worth, so Stock opens on its items. */
const TECHNICIAN_LANDS_ON: Readonly<Record<string, string>> = { ...LANDS_ON, "/stock": "/stock/parts" };

const flow: DriveScript = async ({ page, account, shot, quiet, log, apiGet }) => {
  const [landing, landsOn] = account.role === "TECHNICIAN" ? ["/maintenance", TECHNICIAN_LANDS_ON] : ["/", LANDS_ON];
  let holding = false;
  await page.route("**/v1/**", async (route) => {
    const request = route.request();
    if (holding && request.method() === "GET" && !request.url().includes("/v1/telemetry")) {
      await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
    }
    await route.continue().catch(() => undefined);
  });

  const list = await apiGet("/v1/assets?limit=1&sort=assetCode:asc");
  const firstCode = (list.body as { items?: Array<{ assetCode: string }> }).items?.[0]?.assetCode;

  const failures: string[] = [];
  const measure = async (label: string, start: number, act: () => Promise<void>, home?: { firstVisit: boolean }) => {
    holding = true;
    try {
      await act();
      await quiet();
    } finally {
      holding = false;
    }
    const readyAt = await pageNow(page);
    await page.waitForTimeout(LINGER_MS);
    const shifts = await readShifts(page, start);
    const lines = describe(shifts, start, readyAt);
    const unnamed = shifts.length - named(shifts).length;
    const moved = total(shifts);
    if (home !== undefined) {
      log(`${label}: ${moved.toFixed(4)} for the whole page`);
      if (moved >= HOME_LIMIT) failures.push(`${label}: the whole page moved ${moved.toFixed(4)}, limit ${HOME_LIMIT}`);
    }
    if (lines.length === 0) {
      log(`ok ${label}${unnamed > 0 ? ` (${unnamed} shift(s) outside named regions)` : ""}`);
      return;
    }
    // Usual heights are never exact: a first visit answers for the whole page only.
    if (home?.firstVisit !== true) for (const line of lines) failures.push(`${label}: ${line}`);
    log(`SHIFT ${label}: ${lines.join("; ")}`);
    await shot(`shift-${label}`, { caption: `${label}: something moved after it was drawn` });
  };

  for (const { homeOnly, ...viewport } of VIEWPORTS) {
    await page.setViewportSize(viewport);
    const at = `${viewport.width}px`;
    await tapTo(page, landing);
    await quiet();

    const reload = () => page.reload().then(() => undefined);
    await page.evaluate((key) => localStorage.removeItem(key), PAGE_MEMORY);
    await measure(`${at} first visit to Home`, 0, reload, { firstVisit: true });
    await measure(`${at} reload Home`, 0, reload, { firstVisit: false });
    if (homeOnly) continue;

    for (const path of await sidebarPaths(page)) {
      await measure(`${at} tap ${path}`, await pageNow(page), () => tapTo(page, path, landsOn[path]));
    }

    if (firstCode === undefined) {
      log("no vehicle in the list; vehicle workspace not measured");
    } else {
      await tapTo(page, "/assets");
      await quiet();
      await measure(`${at} open vehicle ${firstCode}`, await pageNow(page), () => tapText(page, firstCode));
    }
  }

  if (failures.length > 0) throw new Error(`${failures.length} layout shift(s) too many; first: ${failures[0]}`);
};

export default flow;
