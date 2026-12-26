import type { DriveContext, DriveScript } from "../browser.js";

/**
 * One move for a person and their login (#887). As Direction: Patrice's login
 * goes from Yaoundé to Douala under App access and takes the staff record
 * along; then the staff record goes back from the Staff tab and takes the login
 * along. After each save both side panels name the same branch, with no reload.
 * Leaves the slot as it found it.
 * Run: pnpm verify drive flow:move-person --lang en
 */
const PERSON = "Patrice";

const flow: DriveScript = async (ctx: DriveContext) => {
  const { page, t, shot, quiet, nav, log } = ctx;
  const heading = () => page.getByRole("heading", { level: 1, name: t("Personnel", "People") }).waitFor();
  const alsoMove = page.locator("[data-slot=also-move]");
  let loads = 0;
  page.on("load", () => (loads += 1));

  async function openPanel(): Promise<string> {
    await quiet();
    await page.locator("[data-slot=data-table], main").getByText(PERSON, { exact: true }).locator("visible=true").first().click();
    const panel = page.getByRole("dialog", { name: PERSON });
    await panel.waitFor();
    await quiet();
    return await panel.innerText();
  }
  async function tab(name: string) {
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await page.getByRole("navigation").or(page.getByRole("tablist")).getByText(name, { exact: true }).locator("visible=true").last().click();
  }
  async function agree(branch: string, other: string) {
    const names = [t("Accès à l'application", "App access"), t("Équipe", "Staff")];
    for (const name of names) {
      await tab(name);
      const text = await openPanel();
      if (!text.includes(branch) || text.includes(other)) throw new Error(`${name}: the panel does not say ${branch}:\n${text}`);
      await shot(`panel-${branch}-${name}`.normalize("NFD").replace(/[^\w-]+/g, "").toLowerCase(), {
        caption: `${name === names[0] ? "App access" : "Staff"} says ${branch}, without reloading the page`,
      });
    }
    log(`both panels say ${branch}`);
  }

  await nav("/more/people/access");
  await heading();
  loads = 0;
  await openPanel();
  await page.getByRole("button", { name: t("Modifier l'utilisateur", "Edit user") }).last().click();
  await page.getByRole("checkbox", { name: "Yaoundé" }).click();
  await page.getByRole("checkbox", { name: "Douala", exact: true }).click();
  await page.getByRole("checkbox", { name: "Bafoussam", exact: true }).click();
  await alsoMove.getByRole("radio", { name: "Bafoussam" }).waitFor();
  await alsoMove.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await shot("several-branches", { caption: "A login may work in several branches; the staff record belongs to one, so it asks which", highlight: alsoMove });
  await page.getByRole("checkbox", { name: "Bafoussam", exact: true }).click();
  await alsoMove.getByText(t("Changer aussi son agence dans l'équipe : Douala", "Also change their branch in Staff: Douala")).waitFor();
  await alsoMove.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await shot("login-takes-staff", { caption: "Moving the login to Douala takes the staff record along", highlight: alsoMove });
  await page.getByRole("button", { name: t("Enregistrer l'utilisateur", "Save user") }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await openPanel();
  await agree("Douala", "Yaoundé");

  await page.getByRole("button", { name: t("Modifier la personne", "Edit person") }).last().click();
  await page.getByRole("radio", { name: "Yaoundé" }).click({ force: true });
  await alsoMove
    .getByText(t("Changer aussi son accès à l'application : Yaoundé", "Also change their app access: Yaoundé"))
    .waitFor();
  await alsoMove.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await shot("staff-takes-login", { caption: "And moving the staff record back to Yaoundé takes the login along", highlight: alsoMove });
  await page.getByRole("button", { name: t("Enregistrer la personne", "Save person") }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await openPanel();
  await agree("Yaoundé", "Douala");
  if (loads > 0) throw new Error(`the page reloaded ${loads} times`);
};

export default flow;
