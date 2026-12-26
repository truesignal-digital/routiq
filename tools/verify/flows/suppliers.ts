import { openSidebar, type DriveScript } from "../browser.js";
import { openListRow } from "../list-row.js";

/**
 * Suppliers (#754, ADR-0016), end to end as Direction, whose expenses post at
 * once: VH003 → Log fuel → the Station picker creates "Total Bonabéri" without
 * leaving the form and the fill-up is saved naming it; Company → Suppliers
 * lists it as a fuel station, a second supplier is added with a type the
 * company did not have and where to find it, and its panel shows both (#888); Money → By supplier shows its 45,000 for the
 * month with entries naming no supplier on their own row, the total equal to
 * the rows; its row opens the Entries list filtered to that supplier.
 * Cross-checked on `GET /v1/finance/entries`, `GET /v1/suppliers` and
 * `GET /v1/finance/supplier-spend`. Mutates the slot (two suppliers, one
 * type, one expense); reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:suppliers --role director --lang en
 */
const SUPPLIER = "Total Bonabéri";

const flow: DriveScript = async ({ page, t, shot, quiet, log, apiGet }) => {
  await (await openSidebar(page)).getByRole("link", { name: t("Camions", "Trucks") }).click();
  await page.locator("[data-slot='module-page-tabs']").getByRole("tab", { name: t("Liste", "List") }).click();
  await openListRow(page, "VH003");
  await page.getByRole("heading", { level: 1, name: "VH003" }).waitFor();
  const assetId = /\/assets\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await quiet();

  const logFuel = page.getByRole("button", { name: t("Enregistrer un plein", "Log fuel"), exact: true });
  if (await logFuel.first().isVisible()) {
    await logFuel.first().click();
  } else {
    const more = page.getByRole("button", { name: t("Plus d'actions", "More actions"), exact: true });
    await ((await more.isVisible()) ? more : page.getByRole("button", { name: t("Plus", "More"), exact: true })).click();
    await page
      .getByRole("dialog", { name: t("Toutes les actions", "All actions") })
      .getByRole("button", { name: new RegExp(t("Enregistrer un plein", "Log fuel")) })
      .click();
  }
  const form = page.getByRole("dialog", { name: t("Enregistrer un plein", "Log fuel") });
  const submit = form.getByRole("button", { name: t("Enregistrer le plein", "Save fuel"), exact: true });
  await submit.waitFor();
  await form.getByLabel(t("Montant payé", "Amount paid"), { exact: true }).fill("45000");
  const fold = form.getByRole("button", { name: new RegExp(t("Plus de détails", "More details")) });
  if (await fold.isVisible()) await fold.click();

  await form.getByRole("combobox", { name: /Station/ }).click();
  const search = page.getByPlaceholder(t("Rechercher un fournisseur", "Search a supplier"));
  await search.fill(SUPPLIER);
  const create = page.getByRole("button", {
    name: t(`Créer le fournisseur « ${SUPPLIER} »`, `Create supplier “${SUPPLIER}”`),
  });
  await create.waitFor();
  await shot("picker-create-offered", {
    caption: "Typing a station that is not in the list offers to create it, without leaving the fuel form",
    highlight: create,
  });
  await create.click();
  const kinds = page.getByRole("combobox", { name: "Type", exact: true });
  await kinds.waitFor();
  await quiet();
  if ((await kinds.inputValue()) !== t("Station-service", "Fuel station")) {
    throw new Error(`the picker suggests "${await kinds.inputValue()}" for a fill-up, not a fuel station`);
  }
  await shot("picker-create-step", {
    caption: "Name already typed, Fuel station chosen for a fill-up",
    highlight: kinds,
  });
  await page.getByRole("button", { name: t("Ajouter le fournisseur", "Add supplier"), exact: true }).click();
  await form.getByRole("combobox", { name: /Station/ }).filter({ hasText: SUPPLIER }).waitFor();
  await shot("picker-picked", {
    caption: "The new station comes back picked in the fuel form",
    highlight: form,
  });

  await submit.click();
  await form.waitFor({ state: "detached" });
  await quiet();

  const suppliers = await apiGet(`/v1/suppliers?q=${encodeURIComponent("bonabéri")}`);
  const supplier = (suppliers.body as { items?: { id: string; displayName: string; kind: string }[] }).items?.find(
    (row) => row.displayName === SUPPLIER,
  );
  if (supplier === undefined || supplier.kind !== "FUEL_STATION") {
    throw new Error(`GET /v1/suppliers?q=bonabéri → ${suppliers.status}; no fuel station named ${SUPPLIER}`);
  }
  const entries = await apiGet(`/v1/finance/entries?assetId=${assetId}`);
  const entry = (
    entries.body as {
      entries?: { entryNumber: string; amountMinor: number; supplierId: string | null; counterpartyName: string | null; economicDate: string }[];
    }
  ).entries?.find((row) => row.amountMinor === 45_000 && row.supplierId === supplier.id);
  if (entry === undefined || entry.counterpartyName !== SUPPLIER) {
    throw new Error(`GET /v1/finance/entries?assetId=${assetId} → no 45,000 entry naming supplier ${supplier.id}`);
  }
  log(`api cross-check: VH003's 45,000 fuel entry names supplier ${supplier.id} (${SUPPLIER})`);

  // Company → Suppliers
  await (await openSidebar(page)).getByRole("link", { name: t("Fournisseurs", "Suppliers"), exact: true }).click();
  await page.getByRole("heading", { level: 1, name: t("Fournisseurs", "Suppliers") }).waitFor();
  // A table row on desktop, a list row on a phone.
  const row = page.locator("main").getByText(SUPPLIER, { exact: true });
  await row.first().waitFor();
  await quiet();
  await shot("suppliers-list", {
    caption: "Company › Suppliers lists the new station with its type",
    highlight: row.first(),
  });

  // A type the company does not have yet, and where to find the place
  const TYPE = t("Vendeur de pneus", "Tyre dealer");
  await page.getByRole("button", { name: t("Nouveau fournisseur", "New supplier"), exact: true }).click();
  const add = page.getByRole("dialog", { name: t("Nouveau fournisseur", "New supplier") });
  // The form places its opening focus late, and only a click or a key cancels that: fill alone sends neither.
  await add.getByLabel(t("Nom", "Name"), { exact: true }).click();
  await add.getByLabel(t("Nom", "Name"), { exact: true }).fill("Pneus Express Akwa");
  await add.getByRole("combobox", { name: "Type", exact: true }).fill(TYPE);
  const addType = page.getByRole("option", { name: new RegExp(TYPE) });
  await addType.waitFor();
  await shot("supplier-type-offered", {
    caption: "Typing a type the company does not have offers to add it",
    highlight: addType,
  });
  await addType.click();
  await add.getByLabel(t("Téléphone", "Phone")).fill("677 00 11 22");
  await add.getByRole("button", { name: new RegExp(t("Plus de détails", "More details")) }).click();
  await add.getByLabel(t("Personne à contacter", "Contact person")).fill("Mme Ngo");
  await add.getByLabel(t("Ville", "Town")).fill("Douala");
  await add.getByLabel(t("Où le trouver", "Where to find it")).fill(t("Derrière la station Total", "Behind the Total station"));
  await quiet();
  await shot("supplier-form", { caption: "Everything but the name and type is optional", highlight: add });
  await add.getByRole("button", { name: t("Ajouter le fournisseur", "Add supplier"), exact: true }).click();
  await add.waitFor({ state: "detached" });
  await quiet();
  await page.locator("main").getByText("Pneus Express Akwa", { exact: true }).first().click();
  const panel = page.getByRole("dialog", { name: "Pneus Express Akwa" });
  await panel.getByRole("link", { name: /677 00 11 22/ }).waitFor();
  await panel.getByText(TYPE).first().waitFor();
  await quiet();
  await shot("supplier-panel", { caption: "The panel: phone one tap away, and where to find it", highlight: panel });
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  const types = await apiGet("/v1/categories?kind=SUPPLIER_TYPE");
  if (!JSON.stringify(types.body).includes(TYPE)) throw new Error(`GET /v1/categories?kind=SUPPLIER_TYPE does not offer ${TYPE}`);
  log(`api cross-check: ${TYPE} is offered next time`);

  // Money → By supplier
  const month = entry.economicDate.slice(0, 7);
  await page.goto(`${new URL(page.url()).origin}/finance/suppliers?month=${month}`);
  const spendLink = page.locator("main").getByRole("link", { name: SUPPLIER, exact: true });
  await spendLink.first().waitFor();
  await quiet();
  const spend = await apiGet(`/v1/finance/supplier-spend?month=${month}`);
  const body = spend.body as {
    rows: { supplier: { id: string } | null; amountMinor: number }[];
    totalMinor: number;
  };
  const sum = body.rows.reduce((total, r) => total + r.amountMinor, 0);
  const mine = body.rows.find((r) => r.supplier?.id === supplier.id);
  if (spend.status !== 200 || mine?.amountMinor !== 45_000 || sum !== body.totalMinor) {
    throw new Error(
      `GET /v1/finance/supplier-spend?month=${month} → ${spend.status}; ${SUPPLIER} ${String(mine?.amountMinor)}, rows sum ${sum}, total ${body.totalMinor}`,
    );
  }
  await shot("spend-by-supplier", {
    caption: "Money › By supplier: the station's 45 000 FCFA for the month, total = the rows",
    highlight: page.locator("main"),
  });
  log(`api cross-check: supplier-spend ${month} rows sum ${sum} = total ${body.totalMinor}`);

  await spendLink.first().click();
  await page.waitForURL(/\/finance\/entries\?.*supplier=/);
  await quiet();
  // A phone's row leaves the entry's number out: its amount is what names it there.
  const phone = (page.viewportSize()?.width ?? 1440) < 768;
  await page.locator("main").getByText(phone ? /45\s000/ : entry.entryNumber).filter({ visible: true }).first().waitFor();
  await shot("entries-by-supplier", {
    caption: "The row opens Entries filtered to that supplier and month",
    highlight: page.locator("main"),
  });
};

export default flow;
