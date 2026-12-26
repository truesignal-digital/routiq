import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "playwright-core";
import { mustCommand, readAs } from "../arrange.js";
import type { DriveContext, DriveScript } from "../browser.js";
import type { SlotState } from "../stack.js";

/**
 * Printed copies (#928): opens each record or list, taps Print, and makes the
 * PDF the browser would print. Every sheet must be A4, carry its number of
 * pages, keep its rows whole and put its frame, its date, branch and person, its
 * amounts and its signature boxes in the same place as every other document. The first run writes what
 * the seed lacks (long lists, long names, a cancelled order, a payment).
 * It starts on the Forms page (#942) and prints every form the role is offered
 * there; a driver, a cashier and Finance stop after it.
 * As a technician it checks that no paper carries an amount the screen hides;
 * as Direction it prints under each kind of company logo, then removes it.
 * The PDFs land in `pdf/` of the run's evidence folder.
 * Mutates the slot; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:print-copies --role admin|technician|director|finance|cashier|driver --lang fr [--viewport 390x844]
 */
const LONG_SUPPLIER = "Établissements Ngo Bassong et Fils, Pièces détachées poids lourds et engins de chantier de Douala-Bassa";
const LONG_ITEM = "Kit complet de réparation du compresseur d'air avec joints, segments, clapets et roulements pour moteur OM 457 LA Euro 3";
const MANY = 45;
const A4 = { width: 595.92, height: 842.88 };

type Row = Record<string, unknown> & { id: string };

interface Records {
  longOrder: string;
  shortOrder: string;
  cancelledOrder: string;
  refusedOrder: string;
  longTransfer: string;
  waitingTransfer: string;
  openRepair: string;
  doneRepair: string;
  trailer: string;
  truck: string;
  openTrip: string;
  closedTrip: string;
  paidEntry: string;
  waitingEntry: string;
}

async function rows(state: SlotState, route: string): Promise<Row[]> {
  const read = await readAs(state, "admin", route);
  if (read.status !== 200) throw new Error(`GET ${route} → ${read.status} ${JSON.stringify(read.body)}`);
  const body = read.body as { items?: Row[]; entries?: Row[] };
  return body.items ?? body.entries ?? [];
}

function one(list: Row[], what: string, match: (row: Row) => boolean): Row {
  const found = list.find(match);
  if (found === undefined) throw new Error(`no ${what} (reseed?)`);
  return found;
}

async function arrange(state: SlotState): Promise<Records> {
  const command = (role: string, name: string, payload: Record<string, unknown>, expected?: number, version?: number) =>
    mustCommand(state, role, name, payload, expected, version);
  const today = new Date().toISOString().slice(0, 10);

  if (!(await rows(state, "/v1/suppliers")).some((supplier) => supplier["displayName"] === LONG_SUPPLIER)) {
    const supplierId = randomUUID();
    await command(
      "admin",
      "register-supplier",
      {
        supplierId,
        displayName: LONG_SUPPLIER,
        type: { code: "PARTS_SELLER" },
        phone: "+237 6 99 12 34 56",
        address: "Zone industrielle de Bassa, derrière la station, face au marché Ndokoti",
        town: "Douala",
      },
      undefined,
      2,
    );
    const items: string[] = [];
    for (let index = 0; index < MANY; index += 1) {
      const id = randomUUID();
      items.push(id);
      const name = index % 9 === 4 ? `${LONG_ITEM.slice(0, 112)} ${index}` : `Pièce de rechange ${String(index + 1).padStart(2, "0")}`;
      await command("admin", "create-inventory-item", { id, name, unit: index % 5 === 0 ? "LITRE" : "PIECE" });
      await command("admin", "record-opening-stock", {
        movementId: randomUUID(),
        itemId: id,
        branchCode: "DLA",
        quantity: 100 + index,
        unitPriceMinor: 1_250 + index * 375,
        economicDate: today,
      });
    }
    const short = one(await rows(state, "/v1/suppliers"), "Auto Pièces Akwa", (row) => row["displayName"] === "Auto Pièces Akwa").id;
    const order = async (supplier: string, lines: Record<string, unknown>[]) => {
      const orderId = randomUUID();
      const revisionId = randomUUID();
      const sent = await command("technician", "submit-purchase-order", { orderId, revisionId, branchCode: "DLA", supplierId: supplier, lines });
      return { orderId, revisionId, rowVersion: sent["rowVersion"] as number };
    };
    const line = (itemId: string, quantity: number, unitPriceMinor: number) => ({ lineKey: randomUUID(), itemId, quantity, unitPriceMinor });
    const long = items.map((itemId, index) => line(itemId, 3 + index, index === 7 ? 12_345_678 : 2_500 + index * 125));
    const big = await order(supplierId, long);
    const approved = await command("admin", "approve-purchase-order", { orderId: big.orderId, revisionId: big.revisionId }, big.rowVersion);
    await command(
      "technician",
      "receive-purchase-order",
      {
        orderId: big.orderId,
        receiptId: randomUUID(),
        entryId: randomUUID(),
        economicDate: today,
        deliveryNoteNumber: "BL-2026/00471",
        lines: long.slice(0, 20).map((ordered) => ({ lineKey: ordered.lineKey, movementId: randomUUID(), quantity: 2 })),
        refusals: [{ lineKey: long[4]?.lineKey, quantity: 1, reason: "DAMAGED" }],
      },
      approved["rowVersion"] as number,
    );
    await order(short, [line(items[0] ?? "", 4, 18_500)]);
    const dropped = await order(short, [line(items[1] ?? "", 2, 9_000)]);
    await command("technician", "cancel-purchase-order", { orderId: dropped.orderId, reason: "Commande passée deux fois" }, dropped.rowVersion);

    const transfer = async (moved: string[]) => {
      const transferId = randomUUID();
      const lines = moved.map((itemId, index) => ({ lineKey: randomUUID(), itemId, quantity: 1 + (index % 7) }));
      const sent = await command("technician", "submit-transfer-order", {
        transferId,
        sourceBranchCode: "DLA",
        destinationBranchCode: "YDE",
        lines,
      });
      return { transferId, lines, rowVersion: sent["rowVersion"] as number };
    };
    const moving = await transfer(items);
    const agreed = await command("admin", "approve-transfer-order", { transferId: moving.transferId }, moving.rowVersion);
    await command(
      "technician",
      "dispatch-transfer",
      {
        transferId: moving.transferId,
        economicDate: today,
        lines: moving.lines.map(({ lineKey, quantity }) => ({ lineKey, movementId: randomUUID(), quantity })),
      },
      agreed["rowVersion"] as number,
    );
    await transfer(items.slice(0, 1));

    const trailer = one(await rows(state, "/v1/assets?search=TR001"), "TR001", (row) => row["assetCode"] === "TR001").id;
    const repair = one(await rows(state, `/v1/work-orders?assetId=${trailer}`), "open repair on TR001", (row) => row["status"] === "APPROVED").id;
    for (const itemId of items.slice(2, 5)) {
      await command("technician", "issue-stock", {
        movementId: randomUUID(),
        entryId: randomUUID(),
        itemId,
        quantity: 2,
        economicDate: today,
        workOrderId: repair,
      });
    }
    const entryId = randomUUID();
    await command(
      "admin",
      "record-expense",
      {
        entryId,
        branchCode: "DLA",
        categoryCode: "REPAIRS",
        economicDate: today,
        amountMinor: 185_000,
        paymentMethod: "CASH",
        supplierId,
        description: "Remplacement des deux pneus arrière et des feux, main-d'œuvre et déplacement compris",
        postings: [{ assetId: trailer, workOrderId: repair, amountMinor: 185_000 }],
        settlement: { paidBy: "NOT_PAID", supplierId },
      },
      undefined,
      4,
    );
    const entry = await readAs(state, "finance", `/v1/finance/entries/${entryId}`);
    const body = entry.body as { settlement?: { settlementId: string } | null; status: string; rowVersion: number };
    if (body.settlement == null) throw new Error(`entry ${entryId} is ${body.status} with no settlement`);
    if (body.status !== "POSTED") await command("finance", "approve-entry", { entryId }, body.rowVersion);
    await command("finance", "record-payment", {
      paymentId: randomUUID(),
      settlementId: body.settlement.settlementId,
      direction: "OUT",
      amountMinor: 60_000,
      method: "CASH",
      reference: "REÇU-0098",
      paidOn: today,
    });
  }

  const before = await rows(state, "/v1/purchase-orders");
  if (!before.some((order) => order["status"] === "REJECTED")) {
    const orderId = randomUUID();
    const revisionId = randomUUID();
    const supplier = one(await rows(state, "/v1/suppliers"), "Auto Pièces Akwa", (row) => row["displayName"] === "Auto Pièces Akwa").id;
    const [item] = await rows(state, "/v1/inventory-items");
    const lines = [{ lineKey: randomUUID(), itemId: item?.id, quantity: 6, unitPriceMinor: 42_000 }];
    const sent = await command("technician", "submit-purchase-order", { orderId, revisionId, branchCode: "DLA", supplierId: supplier, lines });
    await command("admin", "reject-purchase-order", { orderId, revisionId, reason: "Demander un deuxième prix" }, sent["rowVersion"] as number);
  }

  const orders = await rows(state, "/v1/purchase-orders");
  const transfers = await rows(state, "/v1/transfer-orders");
  const trailer = one(await rows(state, "/v1/assets?search=TR001"), "TR001", (row) => row["assetCode"] === "TR001").id;
  const truck = one(await rows(state, "/v1/assets?search=VH001"), "VH001", (row) => row["assetCode"] === "VH001").id;
  const trips = await rows(state, "/v1/activities?limit=20");
  const entries = await rows(state, "/v1/finance/entries?limit=100");
  return {
    longOrder: one(orders, "long order", (row) => row["lineCount"] === MANY).id,
    shortOrder: one(orders, "order waiting", (row) => row["status"] === "WAITING_APPROVAL").id,
    cancelledOrder: one(orders, "cancelled order", (row) => row["status"] === "CANCELLED").id,
    refusedOrder: one(orders, "refused order", (row) => row["status"] === "REJECTED").id,
    longTransfer: one(transfers, "long transfer", (row) => row["lineCount"] === MANY).id,
    waitingTransfer: one(transfers, "transfer waiting", (row) => row["status"] === "WAITING_APPROVAL").id,
    openRepair: one(await rows(state, `/v1/work-orders?assetId=${trailer}`), "open repair", (row) => row["status"] === "APPROVED").id,
    doneRepair: one(await rows(state, `/v1/work-orders?assetId=${truck}`), "finished repair", (row) => row["status"] === "COMPLETED").id,
    trailer,
    truck,
    openTrip: one(trips, "open trip", (row) => row["status"] === "OPEN").id,
    closedTrip: one(trips, "closed trip", (row) => row["status"] === "CLOSED").id,
    paidEntry: one(entries, "paid entry", (row) => row["amountMinor"] === 185_000).id,
    waitingEntry: one(entries, "entry waiting", (row) => row["status"] === "SUBMITTED").id,
  };
}

/** Pages and paper sizes, read from the PDF itself. */
function sheets(pdf: Buffer): { pages: number; a4: boolean } {
  const text = pdf.toString("latin1");
  const boxes = [...text.matchAll(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/g)];
  return {
    pages: [...text.matchAll(/\/Type\s*\/Page\b/g)].length,
    a4: boxes.length > 0 && boxes.every((box) => Math.abs(Number(box[1]) - A4.width) < 1.5 && Math.abs(Number(box[2]) - A4.height) < 1.5),
  };
}

interface Piece {
  classes: string;
  text: string;
  /** Left, right, top and bottom in tenths of a millimetre from the page's corner. */
  place: [number, number, number, number];
  strip: boolean;
  spills: boolean;
}

/** Every part of every page as the browser laid it out. */
async function measure(page: Page) {
  // Unnamed callbacks only: the bundler wraps named ones in a helper the page does not have.
  const pages: Piece[][] = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("#print-root .paper")].map((paper) => {
      const sheet = paper.getBoundingClientRect();
      const scale = 2100 / sheet.width;
      return [...paper.querySelectorAll<HTMLElement>("*")].map((element) => {
        const box = element.getBoundingClientRect();
        return {
          classes: element.className,
          text: element.textContent ?? "",
          place: [box.left - sheet.left, box.right - sheet.left, box.top - sheet.top, box.bottom - sheet.top].map((px) => Math.round(px * scale)) as [number, number, number, number],
          strip: element.parentElement?.classList.contains("paper-body") === true,
          spills: element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 1,
        };
      });
    }),
  );
  return pages.map((pieces) => {
    const named = (name: string) => pieces.filter((piece) => piece.classes.split(" ").includes(name));
    const signatures = named("paper-signature").map((piece) => piece.place);
    const head = named("paper-identity")[0]?.place;
    const strip = named("paper-strip-cell").map((piece) => piece.place.slice(0, 3));
    const foot = named("paper-foot")[0];
    return {
      head: head?.slice(0, 3),
      strip,
      foot: foot === undefined ? undefined : [foot.place[0], foot.place[1], foot.place[3]],
      footText: foot?.text ?? "",
      signatures,
      totals: named("paper-total-value").map((piece) => piece.place[1]),
      lowest: Math.max(0, ...pieces.filter((piece) => piece.strip).map((piece) => piece.place[3])),
      limit: signatures[0]?.[2] ?? foot?.place[2] ?? 0,
      spilling: pieces.filter((piece) => piece.spills).map((piece) => `${piece.classes}: ${piece.text.slice(0, 40)}`),
    };
  });
}

/** A company's logo as three companies might send it. */
const LOGOS = [
  { name: "wide", width: 900, height: 150, ink: "#0b6e4f", ground: undefined },
  { name: "square", width: 400, height: 400, ink: "#ffffff", ground: "#b3261e" },
  { name: "white", width: 520, height: 200, ink: "#ffffff", ground: undefined },
] as const;

async function drawLogo(page: Page, logo: (typeof LOGOS)[number]): Promise<Buffer> {
  const base64 = await page.evaluate(({ width, height, ink, ground }) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const pen = canvas.getContext("2d");
    if (pen === null) throw new Error("no canvas");
    if (ground !== undefined) {
      pen.fillStyle = ground;
      pen.fillRect(0, 0, width, height);
    }
    pen.fillStyle = ink;
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    pen.font = `800 ${Math.min(height * 0.7, width / 3)}px Arial`;
    pen.fillText("NGWA", width / 2, height / 2);
    return canvas.toDataURL("image/png").split(",")[1] ?? "";
  }, logo);
  return Buffer.from(base64, "base64");
}

const amountsIn = (text: string) => new Set([...text.replace(/[^\S\n]/g, " ").matchAll(/(\d[\d ,]*) FCFA/g)].map((found) => found[1] ?? ""));

const digits = (text: string) => Number(text.replace(/\D/g, ""));

/** An order's line total, which the screen leaves to the reader: the quantity times a price it does show. */
const isLineTotal = (amount: string, cells: readonly string[], shown: ReadonlySet<string>) => {
  const [, , quantity, price] = cells;
  const seen = [...amountsIn(price ?? "")][0];
  return quantity !== undefined && seen !== undefined && shown.has(seen) && digits(quantity) * digits(seen) === digits(amount);
};

const flow: DriveScript = async (ctx: DriveContext) => {
  const { page, nav, t, lang, shot, quiet, log, state, account, evidenceDir } = ctx;
  page.setDefaultTimeout(15_000);
  const records = await arrange(state);
  log("arranged");
  const folder = path.join(evidenceDir, "pdf");
  mkdirSync(folder, { recursive: true });
  const print = t("Imprimer", "Print");
  const wrong: string[] = [];
  const frames = new Map<string, string>();

  const paper = async (name: string, press: Locator, expected: { pages?: number; atLeast?: number; says?: string; fromList?: boolean }) => {
    const shown = account.role === "TECHNICIAN" && expected.fromList !== true ? amountsIn(await page.locator("body").innerText()) : undefined;
    await press.waitFor();
    await press.click();
    await page.locator("#print-root .paper").first().waitFor({ state: "attached" });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const pages = await measure(page);
    const text = (await page.locator("#print-root").textContent()) ?? "";
    await page.emulateMedia({ media: "print" });
    const colours = await page.evaluate(() => [
      ...new Set(
        [...document.querySelectorAll("#print-root, #print-root *")].flatMap((element) => {
          const style = getComputedStyle(element);
          return [style.color, style.backgroundColor, style.borderBottomColor];
        }),
      ),
    ]);
    await page.emulateMedia({ media: null });
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: false });
    writeFileSync(path.join(folder, `${lang}-${name}.pdf`), pdf);
    const { pages: count, a4 } = sheets(pdf);
    const check = (ok: boolean, what: string) => {
      if (!ok) wrong.push(`${name}: ${what}`);
    };
    check(a4, "a sheet is not A4");
    check(count === pages.length, `${count} PDF pages for ${pages.length} laid out`);
    if (expected.pages !== undefined) check(count === expected.pages, `${count} pages, not ${expected.pages}`);
    if (expected.atLeast !== undefined) check(count >= expected.atLeast, `${count} pages, fewer than ${expected.atLeast}`);
    if (expected.says !== undefined) check(text.includes(expected.says), `does not say "${expected.says}"`);
    const odd = colours.filter((colour) => !["rgb(0, 0, 0)", "rgb(255, 255, 255)", "rgba(0, 0, 0, 0)"].includes(colour));
    check(odd.length === 0, `not black on white: ${odd.join(", ")}`);
    if (shown !== undefined) {
      const rows = await page
        .locator("#print-root :is(.paper-row, .paper-total, .paper-facts, .paper-notice)")
        .evaluateAll((all) => all.map((row) => [...row.children].map((cell) => cell.textContent ?? "")));
      const hidden = rows.flatMap((cells) => cells.flatMap((cell) => [...amountsIn(cell)].filter((amount) => !shown.has(amount) && !isLineTotal(amount, cells, shown))));
      check(hidden.length === 0, `carries amounts the screen does not show: ${hidden.join(", ")}`);
    }
    check(!/\{\w+\}|undefined|NaN|Invalid Date/.test(text), "a word was not filled in");
    pages.forEach((sheet, index) => {
      check(sheet.footText.endsWith(t(`Page ${index + 1} sur ${count}`, `Page ${index + 1} of ${count}`)), `the foot of page ${index + 1} says "${sheet.footText}"`);
      check(sheet.lowest <= sheet.limit, `page ${index + 1} runs into its foot (${sheet.lowest} past ${sheet.limit})`);
      check(sheet.spilling.length === 0, `page ${index + 1} spills: ${sheet.spilling.join(" | ")}`);
      check(sheet.totals.every((right) => right === 1950), `page ${index + 1} has amounts ending at ${sheet.totals.join(", ")}`);
      const last = index === pages.length - 1;
      check(last === sheet.signatures.length > 0, `page ${index + 1} ${last ? "has no" : "has"} signature boxes`);
      for (const [part, place] of Object.entries({ head: sheet.head, strip: sheet.strip, foot: sheet.foot, ...(last ? { signatures: sheet.signatures } : {}) })) {
        const now = JSON.stringify(place);
        const before = frames.get(part) ?? now;
        frames.set(part, before);
        check(before === now, `page ${index + 1}: ${part} at ${now}, elsewhere ${before}`);
      }
    });
    log(`${name}: ${count} page(s)`);
    // The next touch puts the paper away.
    await page.mouse.move(2, 2);
    await page.keyboard.press("Shift");
    await page.locator("#print-root").waitFor({ state: "detached" });
  };
  const finish = () => {
    for (const fault of wrong) log(`WRONG ${fault}`);
    if (wrong.length > 0) throw new Error(`printed copies:\n${wrong.join("\n")}`);
    log(`every sheet is A4, black on white, with the same frame, amounts and signature boxes: ${JSON.stringify(Object.fromEntries(frames))}`);
  };
  const button = (scope: Page | Locator = page, name = print) => scope.getByRole("button", { name, exact: true }).filter({ visible: true }).first();
  const inMenu = async (menu: Locator, name = print) => {
    await menu.click();
    return page.getByRole("menuitem", { name, exact: true });
  };
  const listMenu = () => button(page, t("Plus d'options", "More options"));
  const blank = t("Imprimer un formulaire vierge", "Print a blank form");
  const main = page.getByRole("main");
  // The page before stays up until the next one is read: its Print must not be the one tapped.
  const open = async (route: string) => {
    const before = await main.innerText();
    await nav(route);
    await page.waitForFunction((text) => document.querySelector("main")?.innerText !== text, before);
    await quiet();
  };

  await open("/forms");
  await shot("forms", { caption: "Every paper this person can print, in one place" });
  const forms = await main.getByRole("listitem").filter({ has: page.locator("h2") }).evaluateAll((all) =>
    all.map((row) => ({
      name: row.querySelector("h2")?.textContent ?? "",
      list: row.querySelector("a")?.getAttribute("href") ?? undefined,
      link: row.querySelector("a")?.getAttribute("aria-label") ?? undefined,
      blank: row.querySelector("button") !== null,
    })),
  );
  log(`forms offered: ${forms.map((form) => form.name).join(" | ")}`);
  for (const [index, form] of forms.entries()) {
    if (form.blank) await paper(`form-${index + 1}-blank`, main.getByRole("button", { name: `${blank}, ${form.name}`, exact: true }), {
      fromList: true,
      ...(form.name === t("Feuille d'inventaire", "Stock count sheet") ? {} : { pages: 1 }),
    });
  }
  for (const [index, form] of forms.entries()) {
    if (form.list === undefined || form.link === undefined) continue;
    if (new URL(page.url()).pathname !== "/forms") await open("/forms");
    await main.getByRole("link", { name: form.link, exact: true }).click();
    await page.waitForURL((url) => url.pathname === form.list);
    // A form that is a page of its own, the QR stickers, is no paper of ours: flow:print-codes prints it.
    if (!form.list.startsWith("/forms/")) {
      await main.getByRole("heading", { level: 1 }).waitFor();
      await quiet();
      await shot(`form-${index + 1}`, { caption: `${form.name}: its own page` });
      continue;
    }
    const line = main.getByRole("button", { name: new RegExp(`^${print}, `) }).filter({ visible: true }).first();
    await line.waitFor();
    await quiet();
    await shot(`form-${index + 1}`, { caption: `${form.name}: the latest ones, each with its Print button`, highlight: line });
    await paper(`form-${index + 1}-${form.list.split("/").at(-1) ?? ""}`, line, { fromList: true });
  }
  if (account.role === "DRIVER" || account.role === "CASHIER" || account.role === "FINANCE") return finish();

  if (account.role === "DIRECTOR") {
    const form = page.locator("[role=dialog]:not([data-slot=toast])");
    for (const logo of LOGOS) {
      await open("/more/company");
      await page.getByRole("button", { name: new RegExp(`^(${t("Ajouter|Remplacer", "Add|Replace")}).*logo`, "i") }).first().click();
      await form.locator("input[type=file]").setInputFiles({ name: `${logo.name}.png`, mimeType: "image/png", buffer: await drawLogo(page, logo) });
      await form.locator("img").waitFor();
      await form.locator("button[type=submit]").click();
      await form.waitFor({ state: "detached" });
      await open(`/stock/orders/${records.shortOrder}`);
      await paper(`logo-${logo.name}`, button(), { pages: 1 });
    }
    await open("/more/company");
    await button(page, t("Retirer le logo", "Remove the logo")).click();
    await form.locator("button[type=submit]").click();
    await form.waitFor({ state: "detached" });
    return finish();
  }

  await open(`/stock/orders/${records.longOrder}`);
  await button().waitFor();
  await shot("purchase-order", { caption: "A purchase order has Print beside its other actions", highlight: button() });
  await paper("purchase-order-45-lines", button(), { atLeast: 2 });
  await open(`/stock/orders/${records.longOrder}?tab=deliveries`);
  await paper("delivery-20-lines", button(page, t("Imprimer le bon de réception", "Print the stock receipt")), { pages: 2 });
  await open(`/stock/orders/${records.shortOrder}`);
  await paper("purchase-order-1-line-waiting", button(), { pages: 1 });
  await open(`/stock/orders/${records.cancelledOrder}`);
  await paper("purchase-order-cancelled", button(), { pages: 1, says: t("Annulé", "Cancelled") });
  await open(`/stock/orders/${records.refusedOrder}`);
  await paper("purchase-order-refused", button(), { pages: 1, says: t("Rejeté", "Rejected") });

  await open(`/stock/transfers/${records.longTransfer}`);
  await paper("transfer-order-45-lines", button(), { atLeast: 2 });
  await open(`/stock/transfers/${records.waitingTransfer}`);
  await paper("transfer-order-1-line-waiting", button(), { pages: 1 });

  await open("/stock/movements?kind=ISSUE");
  await main.getByRole("button", { name: /^Actions/ }).filter({ visible: true }).first().click();
  await paper("stock-issue-one", page.getByRole("menuitem", { name: print, exact: true }), { pages: 1 });
  await open("/stock/movements?kind=RECEIPT");
  await main.getByRole("button", { name: /Pièce de rechange 01|Kit complet/ }).filter({ visible: true }).first().click();
  await page.getByRole("dialog").last().waitFor();
  await quiet();
  await paper("stock-receipt", button(page.getByRole("dialog").last()), { pages: 1 });
  await page.keyboard.press("Escape");

  await open(`/activities/${records.openTrip}`);
  await shot("trip", { caption: "A trip's sheet prints from its page", highlight: button() });
  await paper("trip-open", button(), { pages: 1 });
  await open(`/activities/${records.closedTrip}`);
  await paper("trip-closed", button(), { pages: 1 });

  // A technician records no trip and reads no entry in Money.
  if (account.role !== "TECHNICIAN") {
    await open("/activities/list");
    await paper("trip-blank", await inMenu(listMenu(), blank), { pages: 1 });
    await open(`/finance/entries/${records.waitingEntry}`);
    await paper("expense-waiting", button(), { pages: 1 });
    await open(`/finance/entries/${records.paidEntry}`);
    await paper("expense", button(), { pages: 1 });
    await paper("payment", button(page, t("Imprimer la preuve de paiement", "Print the proof of payment")), { pages: 1 });
  }

  for (const [name, asset, order] of [["open", records.trailer, records.openRepair], ["finished", records.truck, records.doneRepair]] as const) {
    await open(`/assets/${asset}?panel=work_order:${order}`);
    const panel = page.getByRole("dialog").last();
    await panel.waitFor();
    if (name === "open") {
      await paper("stock-issue-work-order", button(panel, t("Imprimer la sortie", "Print the items taken out")), { pages: 1 });
    }
    await paper(`work-order-${name}`, await inMenu(button(panel, t("Autres actions", "More actions"))), {});
  }

  await open("/maintenance/problems");
  await paper("problem-blank", await inMenu(listMenu(), blank), { pages: 1 });

  await open("/stock/counts");
  await shot("counts", { caption: "The count sheet prints from the list of counts" });
  await paper("count-sheet", await inMenu(listMenu(), blank), { atLeast: 2 });

  // Dark mode and a company theme are the screen's own: the paper stays as it was.
  await page.evaluate(() => {
    document.documentElement.classList.add("dark");
    document.documentElement.style.colorScheme = "dark";
    document.documentElement.dataset["theme"] = "PLUM";
  });
  await open(`/stock/orders/${records.shortOrder}`);
  await shot("dark", { caption: "The same order in dark mode with the Plum theme" });
  await paper("dark-plum", button(), { pages: 1 });
  finish();
};

export default flow;
