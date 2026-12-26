import { randomUUID } from "node:crypto";
import type { Locator } from "playwright-core";
import { mustCommand } from "../arrange.js";
import type { DriveScript } from "../browser.js";

/**
 * "Still under warranty" on a work order (#960), on the vehicle with no
 * odometer reading: a repair planned on it says nothing while it has no
 * warranty; with two in force the form names both before anything is sent, and
 * so does the work order in the side panel and in the list; at 101,000 km the
 * one limited to 100,000 km is gone; once the other is ended nothing is said.
 * Mutates the slot; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:warranty-on-work-order --role admin --lang en --viewport 390x844
 */
const REPAIR = "Gearbox slips in third gear";

const flow: DriveScript = async ({ page, nav, quiet, shot, t, log, apiGet, state }) => {
  const list = (await apiGet("/v1/assets")).body as { items: { id: string; assetCode: string; lifecycleStatus: string }[] };
  let vehicle: { id: string; assetCode: string } | undefined;
  for (const candidate of list.items.filter((row) => row.lifecycleStatus === "IN_SERVICE")) {
    const detail = (await apiGet(`/v1/assets/${candidate.id}`)).body as { lastReading: unknown };
    if (detail.lastReading === null) vehicle = candidate;
  }
  if (vehicle === undefined) throw new Error("no vehicle in service without an odometer reading: run pnpm verify up --reseed");
  const { id: assetId, assetCode } = vehicle;

  const still = t("Encore sous garantie", "Still under warranty");
  const lines = (inside: Locator) => inside.locator('[data-tone="covered"] span.block').filter({ hasText: still });
  const expectLines = async (inside: Locator, suppliers: string[]) => {
    if (suppliers.length > 0) await lines(inside).first().waitFor({ timeout: 20_000 });
    const texts = await lines(inside).allTextContents();
    if (texts.length !== suppliers.length || !suppliers.every((name) => texts.some((text) => text.includes(name)))) {
      throw new Error(`expected a line for ${suppliers.join(", ") || "nobody"}, got ${JSON.stringify(texts)}`);
    }
    log(`${assetCode}: ${texts.join(" | ") || "nothing said about a warranty"}`);
  };
  const odometer = (value: number) =>
    mustCommand(state, "admin", "record-meter-reading", {
      readingId: randomUUID(),
      assetId,
      readingType: "ODOMETER",
      value,
      observedAt: new Date().toISOString(),
      source: "MANUAL",
    });
  /** Leaves whatever is open and reloads, so the page shows what the commands above just wrote. */
  const open = async (route: string) => {
    await nav("/");
    await nav(route);
    await page.reload();
  };
  const planRepair = async () => {
    await open(`/assets/${assetId}`);
    await page.getByRole("heading", { level: 1, name: assetCode }).waitFor({ timeout: 30_000 });
    await quiet();
    const all = page.getByRole("button", { name: t("Plus d'actions", "More actions"), exact: true });
    if (await all.isVisible()) await all.click();
    else await page.getByRole("button", { name: t("Plus", "More"), exact: true }).click();
    await page
      .getByRole("dialog", { name: t("Toutes les actions", "All actions") })
      .getByRole("button", { name: new RegExp(t("Planifier une réparation", "Plan a repair")) })
      .click();
    const form = page.getByRole("dialog", { name: t("Planifier une réparation", "Plan a repair") });
    await form.getByLabel(t("Qu'est-ce qu'il faut réparer ?", "What has to be repaired?")).waitFor();
    await quiet();
    return form;
  };

  const plain = await planRepair();
  await expectLines(plain, []);
  await shot("no-warranty", { caption: "A vehicle with no warranty: the form says nothing about one" });

  const [dealer, bodyShop] = ["Concession Akwa", "Carrosserie Bonabéri"] as const;
  const ids: Record<string, string> = {};
  for (const [name, kmLimit, endDate] of [
    [dealer, 100_000, "2027-12-31"],
    [bodyShop, undefined, "2028-06-30"],
  ] as const) {
    const supplierId = randomUUID();
    const warrantyId = randomUUID();
    await mustCommand(state, "admin", "register-supplier", { supplierId, displayName: name, kind: "GARAGE" });
    await mustCommand(state, "admin", "record-warranty", {
      warrantyId,
      assetId,
      startDate: "2026-01-01",
      endDate,
      ...(kmLimit === undefined ? {} : { kmLimit }),
      supplierId,
    });
    ids[name] = warrantyId;
  }

  const unknown = await planRepair();
  await expectLines(unknown, [dealer, bodyShop]);
  await unknown.getByText(t("Aucun relevé de compteur : seules les dates comptent.", "No km reading yet: only the dates count.")).waitFor();
  await shot("km-not-known", { caption: "No odometer reading: judged by the dates, and it says so", highlight: unknown.locator('[data-tone="covered"]') });

  await odometer(80_000);
  const form = await planRepair();
  await expectLines(form, [dealer, bodyShop]);
  await shot("form", { caption: "At 80,000 km the form names both warranties before anyone pays", highlight: form.locator('[data-tone="covered"]') });
  await form.getByLabel(t("Qu'est-ce qu'il faut réparer ?", "What has to be repaired?")).fill(REPAIR);
  await form.getByLabel(t("Coût prévu", "Expected cost")).fill("45000");
  await form.getByRole("button", { name: t("Planifier la réparation", "Plan the repair"), exact: true }).click();
  await page.getByText(t("Réparation planifiée", "Repair planned")).first().waitFor();
  await quiet();

  const orders = (await apiGet(`/v1/work-orders?assetId=${assetId}`)).body as { items: { id: string; description: string }[] };
  const order = orders.items.find(({ description }) => description === REPAIR);
  if (order === undefined) throw new Error("the warranty stopped the work order: it is not in GET /v1/work-orders");
  const openOrder = async () => {
    await open(`/assets/${assetId}?panel=work_order:${order.id}`);
    const panel = page.getByRole("dialog", { name: REPAIR });
    await panel.getByRole("heading", { name: t("Ce qui s'est passé", "What happened") }).waitFor({ timeout: 30_000 });
    await quiet();
    return panel;
  };

  const panel = await openOrder();
  await expectLines(panel, [dealer, bodyShop]);
  await shot("work-order", { caption: "The work order says it too", highlight: panel.locator('[data-tone="covered"]') });

  await open("/maintenance/work-orders");
  await page.getByRole("main").getByRole("button", { name: new RegExp(REPAIR) }).filter({ visible: true }).first().click();
  const fromList = page.getByRole("dialog").last();
  await expectLines(fromList, [dealer, bodyShop]);
  await quiet();
  await shot("from-list", { caption: "And so does the one opened from the list", highlight: fromList.locator('[data-tone="covered"]') });

  await odometer(101_000);
  const past = await openOrder();
  await expectLines(past, [bodyShop]);
  await shot("limit-passed", { caption: "At 101,000 km the 100,000 km warranty is no longer named", highlight: past.locator('[data-tone="covered"]') });

  await mustCommand(state, "admin", "end-warranty", {
    warrantyId: randomUUID(),
    assetId,
    endsWarrantyId: ids[bodyShop],
    reason: "Cancelled by the supplier",
  });
  await expectLines(await openOrder(), []);
  await shot("none-left", { caption: "With the other one ended, nothing is said" });
};

export default flow;
