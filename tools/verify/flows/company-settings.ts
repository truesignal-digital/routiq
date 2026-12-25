import type { Page } from "playwright-core";
import { openSidebar, type DriveScript } from "../browser.js";

/**
 * Company settings (#888, #889), end to end as Direction: the company's name is
 * changed, then a wide, a square and a dark logo go up one after the other and
 * the menu shows each beside "by ROUTIQ", in both themes and in the collapsed
 * rail; the green logo offers its colours and one is chosen, a red or black one
 * offers none; a file that only claims to be a picture is refused; Branches, Categories
 * and Approvals open from their tabs, a category is added; the logo is removed
 * and the ROUTIQ one is back. As an Administrator it checks there is no
 * Branches tab and no way to add a category.
 * Mutates the slot: the name switches between two, and one category is added.
 * Run: pnpm verify drive flow:company-settings --role director --lang fr
 */
interface Drawing {
  width: number;
  height: number;
  ink: string;
  text: string;
  /** Left out, the picture is transparent. */
  ground?: string;
}

const WIDE: Drawing = { width: 900, height: 150, ink: "#0b6e4f", text: "TRANSPORTS NGWA" };
const SQUARE: Drawing = { width: 400, height: 400, ink: "#ffffff", text: "TN", ground: "#b3261e" };
const DARK: Drawing = { width: 520, height: 200, ink: "#101820", text: "NGWA" };

async function draw(page: Page, drawing: Drawing): Promise<Buffer> {
  const base64 = await page.evaluate(({ width, height, ink, text, ground }) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx === null) throw new Error("no canvas");
    if (ground !== undefined) {
      ctx.fillStyle = ground;
      ctx.fillRect(0, 0, width, height);
    }
    ctx.fillStyle = ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    let size = height;
    do {
      size -= 2;
      ctx.font = `800 ${size}px Arial`;
    } while (ctx.measureText(text).width > width * 0.96);
    ctx.fillText(text, width / 2, height / 2);
    return canvas.toDataURL("image/png").split(",")[1] ?? "";
  }, drawing);
  return Buffer.from(base64, "base64");
}

const flow: DriveScript = async ({ page, account, t, shot, quiet, log, apiGet, expectRefusal }) => {
  const expect = (ok: boolean, what: string) => {
    log(`${ok ? "PASS" : "FAIL"} ${what}`);
    if (!ok) throw new Error(what);
  };
  page.setDefaultTimeout(10_000);
  const phone = (page.viewportSize()?.width ?? 1440) < 768;
  const tab = (fr: string, en: string) => page.getByRole("tab", { name: t(fr, en), exact: true });
  const button = (fr: string, en: string) => page.getByRole("button", { name: t(fr, en), exact: true });
  const header = page.locator("[data-sidebar=header]").filter({ visible: true }).first();
  const theme = (dark: boolean) => page.evaluate((on) => document.documentElement.classList.toggle("dark", on), dark);

  await (await openSidebar(page)).getByRole("link", { name: t("Paramètres de l'entreprise", "Company settings"), exact: true }).click();
  await page.getByRole("heading", { level: 1, name: t("Paramètres de l'entreprise", "Company settings") }).waitFor();
  await page.getByRole("heading", { level: 2, name: "Logo" }).waitFor();
  await quiet();
  await shot("company", { caption: "Company settings opens on the company itself: logo, name, and what ROUTIQ set" });

  if (account.role !== "DIRECTOR") {
    expect((await tab("Agences", "Branches").count()) === 0, "an Administrator has no Branches tab");
    await tab("Catégories", "Categories").click();
    await page.locator('[data-slot="data-table-row"], table tbody tr').first().waitFor();
    await quiet();
    expect((await button("Créer une catégorie", "Create a category").count()) === 0, "an Administrator reads categories without changing them");
    await shot("categories-read-only", { caption: "An Administrator reads the categories" });
    await page.goto(`${new URL(page.url()).origin}/more/branches`);
    await page.getByRole("heading", { level: 1, name: t("Agences", "Branches") }).waitFor();
    await shot("branches-refused", { caption: "An old Branches link says who can open it" });
    return;
  }

  const colours = page.getByRole("dialog", { name: t("Choisir la couleur", "Choose the colour") });
  const backToRoutiq = async () => {
    await button("Choisir la couleur", "Choose the colour").click();
    await colours.getByRole("radio", { name: t("Couleurs de ROUTIQ", "ROUTIQ colours") }).check();
    await colours.locator("button[type=submit]").click();
    await colours.waitFor({ state: "detached" });
    await page.locator("html:not([data-company-colour])").waitFor({ state: "attached" });
  };
  if ((await page.locator("html[data-company-colour]").count()) > 0) await backToRoutiq();

  // The name
  await button("Modifier le nom", "Change the name").click();
  const nameForm = page.getByRole("dialog", { name: t("Modifier le nom", "Change the name") });
  const nameField = nameForm.getByRole("textbox", { name: t("Nom", "Name") });
  const [seeded, renamed] = ["Transports Ngwa", "Transports Ngwa et Fils"];
  const name = (await nameField.inputValue()) === renamed ? seeded : renamed;
  await nameField.fill(name);
  await quiet();
  await shot("name-form", { caption: "The name is edited in a dialog", highlight: nameForm });
  await nameForm.locator("button[type=submit]").click();
  await nameForm.waitFor({ state: "detached" });
  await page.locator("main").getByText(name, { exact: true }).first().waitFor();

  // A file that only claims to be a picture
  const choose = async (buffer: Buffer, name: string) => {
    await page
      .getByRole("button", { name: new RegExp(`^(${t("Ajouter|Remplacer", "Add|Replace")}).*logo`, "i") })
      .first()
      .click();
    const dialog = page.getByRole("dialog").filter({ has: page.locator("input[type=file]") });
    await dialog.locator("input[type=file]").setInputFiles({ name, mimeType: "image/png", buffer });
    return dialog;
  };
  expectRefusal({ status: 415, url: /\/v1\/artifacts/ });
  expectRefusal({ status: 422, url: /\/v1\// });
  expectRefusal({ status: 400, url: /\/v1\/artifacts/ });
  const refused = await choose(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>"), "logo.png");
  await refused.locator("button[type=submit]").click();
  await refused.getByRole("alert").first().waitFor();
  await quiet();
  await shot("logo-refused", { caption: "A drawing renamed .png is refused by what it holds, not by its name", highlight: refused });
  await page.keyboard.press("Escape");
  await button("Abandonner", "Discard").click();
  await refused.first().waitFor({ state: "detached" });

  for (const [name, drawing] of [["wide", WIDE], ["square", SQUARE], ["dark", DARK]] as const) {
    const dialog = await choose(await draw(page, drawing), `logo-${name}.png`);
    await dialog.locator("img").waitFor();
    await quiet();
    await shot(`${name}-form`, { caption: `The ${name} logo, seen before it is saved`, highlight: dialog });
    await dialog.locator("button[type=submit]").click();
    await dialog.waitFor({ state: "detached" });
    if (name === "wide") {
      await colours.getByRole("radio").first().waitFor();
      expect((await colours.getByRole("radio").count()) === 4, "the green logo offers three colours and ROUTIQ's");
      await quiet();
      await shot("colour-form", { caption: "A saved logo offers its colours, each shown on a button", highlight: colours });
      await colours.getByRole("radio", { name: t("Vert", "Green"), exact: true }).check();
      await colours.locator("button[type=submit]").click();
      await colours.waitFor({ state: "detached" });
      await page.locator("html[data-company-colour=STRONG]").waitFor({ state: "attached" });
      await quiet();
      await shot("colour-page", { caption: "The company's page in its colour" });
      await theme(true);
      await page.waitForTimeout(400);
      await shot("colour-page-dark", { caption: "The same colour, lighter, in the dark theme" });
      await theme(false);
    } else {
      await quiet();
      await page.getByText(t("Ce logo n'a pas de couleur utilisable", "This logo has no colour the app can use")).waitFor();
      expect((await colours.count()) === 0, `the ${name} logo offers no colour and opens no dialog`);
    }
    await quiet();
    await openSidebar(page);
    await page.waitForTimeout(500);
    await header.locator("[data-slot=company-logo] img").waitFor();
    expect(await header.getByText(t("par ROUTIQ", "by ROUTIQ")).isVisible(), `the menu shows the ${name} logo with "by ROUTIQ"`);
    await shot(`${name}-menu`, { caption: `The menu with the ${name} logo` });
    await theme(true);
    await page.waitForTimeout(400);
    await shot(`${name}-menu-dark`, { caption: `The ${name} logo in the dark theme` });
    await theme(false);
    await page.waitForTimeout(400);
    if (phone) {
      await page.keyboard.press("Escape");
      await header.waitFor({ state: "detached" }).catch(() => undefined);
      await page.waitForTimeout(400);
      await shot(`${name}-page`, { caption: `The page with the ${name} logo` });
    } else {
      const toggle = page.getByRole("button", { name: t("Afficher ou masquer le menu", "Show or hide the menu") }).first();
      await toggle.click();
      await page.locator("[data-collapsible=icon]").waitFor();
      await page.waitForTimeout(400);
      await shot(`${name}-rail`, { caption: `Collapsed, with the ${name} logo` });
      await toggle.click();
      await page.locator("[data-state=expanded]").first().waitFor();
    }
  }

  // The other tabs
  await tab("Agences", "Branches").click();
  await quiet();
  await shot("branches", { caption: "Branches live in Company settings" });
  await page.goto(`${new URL(page.url()).origin}/more/branches`);
  await page.waitForURL(/\/more\/company\?tab=branches/);
  log("PASS the old Branches address opens the tab");

  await tab("Catégories", "Categories").click();
  await quiet();
  await shot("categories", { caption: "Every list of categories, one of them at a time with the filter" });
  await button("Créer une catégorie", "Create a category").click();
  const add = page.getByRole("dialog", { name: t("Créer une catégorie", "Create a category") });
  const category = `${t("Lavage", "Washing")} ${Date.now() % 100_000}`;
  await add.getByRole("combobox").first().click();
  await page.getByRole("option", { name: t("Catégorie de dépense", "Expense category") }).click();
  await add.getByText("Direct", { exact: true }).click();
  await add.getByRole("textbox", { name: t("Nom en français", "French name") }).fill(category);
  await quiet();
  await shot("category-form", { caption: "A new expense category: its name and where it counts", highlight: add });
  await add.locator("button[type=submit]").click();
  await add.waitFor({ state: "detached" });
  await quiet();
  const offered = await apiGet("/v1/categories?kind=EXPENSE_CATEGORY");
  expect(JSON.stringify(offered.body).includes(category), "GET /v1/categories offers the new category");

  await tab("Approbations", "Approvals").click();
  await quiet();
  await shot("approvals", { caption: "What needs an approval" });

  // The colour is the company's own choice: the new logos left it as it was.
  if (phone) await page.keyboard.press("Escape");
  await tab("Entreprise", "Company").click();
  expect((await page.locator("html[data-company-colour=STRONG]").count()) === 1, "a new logo leaves the colour as it was");
  await backToRoutiq();

  // Remove
  await button("Retirer le logo", "Remove the logo").click();
  const remove = page.getByRole("dialog", { name: t("Retirer le logo", "Remove the logo") });
  await quiet();
  await shot("logo-remove", { caption: "Removing says what the app shows next", highlight: remove });
  await remove.locator("button[type=submit]").click();
  await remove.waitFor({ state: "detached" });
  await quiet();
  await openSidebar(page);
  await header.locator("[data-slot=routiq-logo]").waitFor();
  expect((await header.locator("[data-slot=company-logo]").count()) === 0, "without a logo the menu is ROUTIQ's again");
  const settings = await apiGet("/v1/company-settings");
  expect(settings.status === 200 && (settings.body as { logo: unknown }).logo === null, "GET /v1/company-settings holds no logo");
};

export default flow;
