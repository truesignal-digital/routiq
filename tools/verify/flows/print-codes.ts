/**
 * Vehicle QR codes (#768): the code on the vehicle's Details tab, the sheet for
 * every vehicle, and the paper each prints on. The PDFs next to the pictures
 * are what the printer gets. A repair printed from the same tab still comes
 * out as the repair. Opens one printed address at the end.
 * Run: pnpm verify drive flow:print-codes --role admin --lang en --viewport 390x844
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { DriveScript } from "../browser.js";

interface PrintedCode {
  id: string;
  assetCode: string;
  registrationNumber: string | null;
  address: string;
}

const script: DriveScript = async ({ page, state, evidenceDir, nav, quiet, shot, t, log, apiGet }) => {
  const { codes } = (await apiGet("/v1/assets/codes")).body as { codes: PrintedCode[] | null };
  if (codes === null) throw new Error("the slot's API has no PUBLIC_URL");
  const vehicle = codes.find((code) => code.registrationNumber !== null);
  if (vehicle === undefined) throw new Error("GET /v1/assets/codes lists no vehicle with a plate");
  if (new URL(vehicle.address).origin !== new URL(state.urls.web).origin) throw new Error(`the code names ${vehicle.address}`);

  // Headless Chrome opens no print dialog: count the calls, then print the page to a file.
  await page.evaluate(() => {
    const counted = window as unknown as { printed: number };
    counted.printed = 0;
    window.print = () => {
      counted.printed += 1;
    };
  });
  const paper = async (name: string, button: string, pages: number) => {
    await page.getByRole("button", { name: button, exact: true }).click();
    const printed = await page.evaluate(() => (window as unknown as { printed: number }).printed);
    if (printed === 0) throw new Error(`"${button}" did not print`);
    const pdf = await page.pdf({ preferCSSPageSize: true });
    await writeFile(path.join(evidenceDir, `${name}.pdf`), pdf);
    const found = pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length ?? 0;
    if (found !== pages) throw new Error(`${name}.pdf has ${found} pages, not ${pages}`);
    log(`${name}.pdf: ${found} page(s)`);
  };

  await nav(`/assets/${vehicle.id}/details`);
  const drawing = page.getByRole("img", { name: t(`Code QR du camion ${vehicle.assetCode}`, `QR code of truck ${vehicle.assetCode}`) });
  await drawing.first().waitFor({ timeout: 30_000 });
  await quiet();
  await drawing.first().scrollIntoViewIfNeeded();
  await shot("vehicle-code", { caption: "Every vehicle's Details tab has its QR code", highlight: drawing.first() });
  await paper("one-vehicle", t("Imprimer ce code", "Print this code"), 1);

  // The labels are on this page too: a repair printed over it must come out as the repair, not as labels or a blank sheet.
  const { items: repairs } = (await apiGet("/v1/work-orders?limit=1")).body as {
    items: { id: string; asset: { id: string } }[];
  };
  const repair = repairs[0];
  if (repair === undefined) throw new Error("the slot has no work order to print");
  await nav(`/assets/${repair.asset.id}/details?panel=work_order:${repair.id}`);
  await page.locator("[data-print-sheet]").waitFor({ state: "attached", timeout: 30_000 });
  await page.getByRole("dialog").getByRole("button", { name: t("Autres actions", "More actions") }).click();
  await page.getByRole("menuitem", { name: t("Imprimer", "Print"), exact: true }).click();
  await page.locator("#print-root .paper-head").first().waitFor({ state: "attached" });
  await page.emulateMedia({ media: "print" });
  const onPaper = await page.evaluate(() =>
    ["#print-root", "[data-print-sheet]"].map((part) => (document.querySelector(part)?.getBoundingClientRect().height ?? 0) > 0),
  );
  await writeFile(path.join(evidenceDir, "repair-over-codes.pdf"), await page.pdf({ preferCSSPageSize: true }));
  await page.emulateMedia({ media: null });
  if (String(onPaper) !== "true,false") throw new Error(`the repair and the labels on paper: ${String(onPaper)}`);
  log("repair-over-codes.pdf: the repair prints, the labels stay out");

  await nav("/assets/list");
  await page.locator("[data-slot='list-actions']").click();
  const entry = page.getByRole("menuitem", { name: t("Imprimer les codes QR", "Print QR codes") });
  await entry.waitFor();
  await shot("list-menu", { caption: "The vehicle list opens the sheet for the whole fleet", highlight: entry });
  await entry.click();
  await page.getByRole("heading", { level: 1, name: t("Codes QR des camions", "Truck QR codes") }).waitFor({ timeout: 30_000 });
  await quiet();
  await shot("all-codes", { caption: `All ${codes.length} vehicles, ready to print on A4` });
  await paper("all-vehicles", t("Imprimer", "Print"), Math.ceil(codes.length / 12));

  await page.goto(vehicle.address);
  await page.getByRole("heading", { level: 1, name: vehicle.assetCode }).waitFor({ timeout: 60_000 });
  await quiet();
  await shot("code-opened", { caption: "Scanning a code opens that vehicle" });
};

export default script;
