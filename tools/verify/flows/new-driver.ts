import { signOutThroughNameMenu, type DriveScript } from "../browser.js";
import { resolveAccount } from "../accounts.js";
import { listRow } from "../list-row.js";

/**
 * A new driver, from nothing to signed in, without leaving People: register
 * them, "Create their login" from the confirmation, then sign in as them with
 * the PIN that was typed and choose their own. Ends with an API cross-check
 * that the login is linked to the person. Mutates the slot (one person and one
 * login a run, named after the minute).
 * Run: pnpm verify drive flow:new-driver --role admin --lang en --reel
 */
const flow: DriveScript = async ({ page, t, shot, quiet, nav, log, apiGet }) => {
  const stamp = Date.now().toString(36).slice(-5);
  const name = `Paul Eto ${stamp}`;
  const username = `paul${stamp}`;

  await nav("/more/people/staff");
  await page.getByRole("heading", { level: 1, name: t("Personnel", "People") }).waitFor();
  await quiet();
  await page.getByRole("button", { name: t("Ajouter une personne", "Add a person") }).first().click();
  const form = page.getByRole("dialog", { name: t("Ajouter une personne", "Add a person") });
  await form.getByLabel(t("Nom complet", "Full name")).fill(name);
  const douala = form.getByRole("radio", { name: "Douala", exact: true });
  if ((await douala.count()) > 0) await form.getByText("Douala", { exact: true }).click();
  await shot("person", { caption: "Boris registers a new driver", highlight: form });
  await form.getByRole("button", { name: t("Enregistrer la personne", "Register person"), exact: true }).click();

  const create = page.getByRole("button", { name: t("Créer son identifiant", "Create their login"), exact: true });
  await create.waitFor();
  await quiet();
  await shot("no-login-yet", { caption: "It says Paul cannot sign in yet, and offers to fix it here", highlight: create });
  await create.click();

  const login = page.getByRole("dialog", { name: t("Créer son identifiant", "Create their login") });
  await login.waitFor();
  if ((await login.getByLabel(t("Nom complet", "Full name")).inputValue()) !== name) throw new Error("the name was not carried over");
  const role = login.getByRole("combobox", { name: t("Rôle", "Role") });
  await role.click();
  await page.getByRole("option", { name: t("Chauffeur", "Driver"), exact: true }).click();
  await login.getByLabel(t("Identifiant de connexion", "Login username")).fill(username);
  await login.getByLabel(t("Code PIN", "PIN"), { exact: true }).fill("4821");
  await login.getByLabel(t("Confirmer le code PIN", "Confirm PIN")).fill("4821");
  await quiet();
  await shot("login", { caption: "Name and branch are already there; the PIN's length is said", highlight: login });
  await login.getByRole("button", { name: t("Créer l'identifiant", "Create the login"), exact: true }).click();
  await login.waitFor({ state: "hidden" });
  await page.getByText(t("peut maintenant se connecter", "can now sign in")).first().waitFor();
  await quiet();
  const row = listRow(page, name);
  await row.getByText(username).waitFor();
  await shot("linked", { caption: "Paul's line now shows the login", highlight: row });

  const persons = (await apiGet("/v1/persons")).body as { items?: Array<{ displayName: string; loginPrincipalId: string | null }> };
  if (persons.items?.find((person) => person.displayName === name)?.loginPrincipalId == null) throw new Error(`${name} has no login`);
  log(`api cross-check: ${name} has a login`);

  await signOutThroughNameMenu(page);
  await page.getByLabel(/^(Code de l'entreprise|Company code)$/).fill(resolveAccount("admin").workspace);
  await page.getByLabel(/^(Identifiant|Username)$/).fill(username);
  await page.getByLabel(/^(Code PIN|PIN code)$/).fill("4821");
  await page.getByRole("button", { name: /^(Se connecter|Sign in)$/ }).click();
  await page.waitForURL((url) => url.pathname === "/choose-pin");
  await quiet();
  await shot("signed-in", { caption: "Paul signs in with that PIN and chooses their own" });
};

export default flow;
