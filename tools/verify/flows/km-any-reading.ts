import { openSidebar, type DriveScript } from "../browser.js";
import { openListRow } from "../list-row.js";
import { fillProblem, leaveConfirmation, reportProblem } from "../report-problem.js";

/**
 * Km from any odometer reading (#755), with Trips off: the workshop opens a
 * work order on VH003 and the form shows the last reading; the reading typed
 * with it is saved with the order. A problem report then gets a reading lower
 * than that one: the form warns, and saves it. The Trucks Overview then counts
 * VH003's km as not known and says why. Cross-checked on `GET /v1/assets/:id`
 * and `GET /v1/assets/usage`.
 *
 * Precondition (vendor CLI, see features/settings.md):
 *   pnpm --filter @routiq/api entitlement --workspace transports-ngwa --disable-module ACTIVITIES --reason "test"
 * Turn it back on with --enable-module ACTIVITIES --reason "test", or `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:km-any-reading --role technician --lang en --reel
 */
const flow: DriveScript = async ({ page, t, shot, quiet, log, apiGet }) => {
  const me = (await apiGet("/v1/me")).body as { enabledModules?: string[] };
  if (me.enabledModules?.includes("ACTIVITIES") !== false) {
    throw new Error("precondition: turn Trips off first (entitlement --disable-module ACTIVITIES)");
  }
  log(`modules on: ${me.enabledModules.join(", ")}`);

  await (await openSidebar(page)).getByRole("link", { name: t("Camions", "Trucks") }).click();
  await page.locator("[data-slot='module-page-tabs']").getByRole("tab", { name: t("Liste", "List") }).click();
  await openListRow(page, "VH003");
  await page.getByRole("heading", { level: 1, name: "VH003" }).waitFor();
  const assetId = /\/assets\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await quiet();

  const lastOf = async () =>
    ((await apiGet(`/v1/assets/${assetId}`)).body as { lastReading?: { readingType: string; value: number } | null }).lastReading;
  const before = await lastOf();
  const start = before?.readingType === "ODOMETER" ? before.value : 200_000;
  const higher = start + 1200;
  const lower = start + 200;

  const openAction = async (name: string) => {
    const direct = page.getByRole("button", { name, exact: true });
    if (await direct.first().isVisible()) {
      await direct.first().click();
      return;
    }
    const more = page.getByRole("button", { name: t("Plus d'actions", "More actions"), exact: true });
    await ((await more.isVisible()) ? more : page.getByRole("button", { name: t("Plus", "More"), exact: true })).click();
    await page
      .getByRole("dialog", { name: t("Toutes les actions", "All actions") })
      .getByRole("button", { name: new RegExp(name) })
      .first()
      .click();
  };

  // A work order with the odometer, Trips off.
  await openAction(t("Planifier la réparation", "Plan the repair"));
  const order = page.getByRole("dialog", { name: t("Planifier la réparation", "Plan the repair") });
  await order.getByRole("button", { name: t("Plus de détails", "More details") }).click();
  const lastLine = order.getByText(t(`Dernier relevé`, `Last reading`));
  await lastLine.waitFor();
  await order.getByLabel(t("Qu'est-ce qu'il faut réparer ?", "What has to be repaired?"), { exact: true }).fill("Vidange et filtres");
  await order.getByLabel(t("Coût prévu", "Expected cost"), { exact: true }).fill("0");
  await order.getByLabel(t("Compteur", "Km reading"), { exact: true }).fill(String(higher));
  await shot("work-order-odometer", {
    caption: "Trips off: opening a work order asks for the odometer, with the last reading under it",
    highlight: order,
  });
  await order.getByRole("button", { name: t("Planifier la réparation", "Plan the repair"), exact: true }).click();
  await leaveConfirmation({ page, t }, new RegExp(t("Réparation planifiée", "Repair planned")));
  await order.waitFor({ state: "detached" });
  await quiet();
  await shot("work-order-saved", { caption: "Saved: the work order and its odometer reading" });
  const afterOrder = await lastOf();
  if (afterOrder?.value !== higher) throw new Error(`last reading ${String(afterOrder?.value)}, expected ${higher}`);
  log(`api cross-check: VH003 last odometer is ${higher} after the work order`);

  // The panel goes back to the problem the order answers: close it first.
  const panelClose = page.getByRole("button", { name: t("Fermer", "Close"), exact: true });
  if (await panelClose.first().isVisible()) await panelClose.first().click();
  await quiet();

  // A problem report with a lower reading: warned, saved.
  await openAction(t("Signaler un problème", "Report a problem"));
  const report = page.getByRole("dialog", { name: t("Signaler un problème", "Report a problem") });
  await report.getByRole("button", { name: t("Plus de détails", "More details") }).click();
  await report.getByLabel(t("Compteur", "Km reading"), { exact: true }).fill(String(lower));
  const warning = report.getByText(t("Le relevé est inférieur au précédent", "The reading is lower than the previous one"));
  await warning.waitFor();
  await fillProblem({ t }, report, { what: "Pneu avant usé", canDrive: true });
  await shot("report-lower", {
    caption: "A reading below the last one: the form warns, and will save it flagged",
    highlight: report,
  });
  await reportProblem({ page, t, quiet }, report, { what: "Pneu avant usé", canDrive: true });

  const usage = (await apiGet("/v1/assets/usage")).body as {
    vehicles: { assetCode: string; period: { known: boolean; readingDecreased: boolean; source: string | null } | null }[];
  };
  const vh003 = usage.vehicles.find((row) => row.assetCode === "VH003");
  if (vh003?.period?.known !== false || !vh003.period.readingDecreased) {
    throw new Error(`usage VH003 period ${JSON.stringify(vh003?.period)}: expected km not known after a lower reading`);
  }
  log("api cross-check: VH003 km this month not known, a reading went down");

  await (await openSidebar(page)).getByRole("link", { name: t("Camions", "Trucks") }).click();
  await page.locator("[data-slot='module-page-tabs']").getByRole("tab", { name: t("Vue d'ensemble", "Overview") }).click();
  const coverage = page.locator("[data-slot='km-coverage']");
  await coverage.waitFor();
  await quiet();
  await shot("km-coverage", {
    caption: "Trucks Overview: km come from readings with Trips off; the truck whose reading went down is not counted",
    highlight: coverage,
  });
};

export default flow;
