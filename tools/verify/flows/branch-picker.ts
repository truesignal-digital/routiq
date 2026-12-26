import type { Locator } from "playwright-core";
import type { DriveScript } from "../browser.js";

/**
 * The branch picker never picks a branch by itself (#722, #742). As the
 * Administrateur on People, App access: "Add a user" → untick "All branches" leaves every
 * branch unticked, says "Choose at least one branch." and holds "Add user";
 * Sali's "Edit user" (a driver on every branch) → untick "All
 * branches" does the same and holds "Save user";
 * Patrice's "Edit user" (a Yaoundé-only driver: an Administrateur
 * may not manage another Administrateur such as Amadou) → untick Yaoundé leaves
 * nothing ticked, "All branches" stays unticked and "Save user" is held; Escape
 * closes it and GET /v1/members still has Patrice on YDE and Sali on all
 * branches. No command is sent.
 * Run: pnpm verify drive flow:branch-picker --role admin --lang en (and --lang fr)
 */
const flow: DriveScript = async ({ page, t, nav, shot, quiet, log, apiGet }) => {
  const commands: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname.startsWith("/v1/commands")) commands.push(new URL(req.url()).pathname);
  });

  const allBranches = t("Toutes les agences", "All branches");
  const emptyMessage = t("Choisissez au moins une agence.", "Choose at least one branch.");
  const ticked = async (scope: Locator) => {
    const names: string[] = [];
    for (const box of await scope.getByRole("checkbox").all()) {
      if ((await box.getAttribute("aria-checked")) !== "false") names.push((await box.evaluate((el) => el.closest("label")?.textContent ?? el.outerHTML)).trim());
    }
    return names;
  };

  await nav("/more/people/access");
  const targetRow = page.getByRole("row").filter({ hasText: "Patrice" });
  const allRow = page.getByRole("row").filter({ hasText: "Sali" });
  await targetRow.waitFor();
  await allRow.waitFor();
  await quiet();

  await page.getByRole("button", { name: t("Ajouter un utilisateur", "Add a user"), exact: true }).click();
  const addPanel = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: t("Ajouter un utilisateur", "Add a user") }) });
  await addPanel.waitFor();
  const addAll = addPanel.getByRole("checkbox", { name: allBranches });
  if ((await addAll.getAttribute("aria-checked")) !== "true") throw new Error("Add a user: an Administrator with every branch should start on All branches");
  await addAll.click();
  await addPanel.getByRole("checkbox", { name: "Douala" }).waitFor();
  const addTicked = await ticked(addPanel);
  if (addTicked.length > 0) throw new Error(`Add a user: unticking All branches left ticked: ${addTicked.join(", ")}`);
  const addBoxes = await addPanel.getByRole("checkbox").count();
  if (addBoxes < 4) throw new Error(`Add a user: expected All branches plus three branches, found ${addBoxes} checkboxes`);
  await addPanel.getByText(emptyMessage, { exact: true }).waitFor();
  const addUser = addPanel.getByRole("button", { name: t("Ajouter l'utilisateur", "Add user"), exact: true });
  if (!(await addUser.isDisabled())) throw new Error('Add a user: "Add user" is enabled with no branch chosen');
  log(`add-member: ${addBoxes} checkboxes, none ticked; "${emptyMessage}" shown; submit disabled`);
  await shot("add-user-no-branch", {
    caption: "Add a user: unticking All branches ticks no branch, asks for at least one and holds Add user",
    highlight: addPanel.locator("fieldset"),
  });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: t("Abandonner", "Discard"), exact: true }).click();
  await addPanel.waitFor({ state: "hidden" });

  const changeRoleName = t("Modifier l'utilisateur", "Edit user");
  const roleDialog = page.getByRole("dialog", { name: changeRoleName });
  const saveRole = roleDialog.getByRole("button", { name: t("Enregistrer l'utilisateur", "Save user"), exact: true });
  const openChangeRole = async (row: Locator) => {
    await row.getByRole("button", { name: "Actions", exact: true }).click();
    await page.getByRole("menuitem", { name: changeRoleName }).click();
    await roleDialog.waitFor();
  };

  await openChangeRole(allRow);
  const allRoleAll = roleDialog.getByRole("checkbox", { name: allBranches });
  if ((await allRoleAll.getAttribute("aria-checked")) !== "true") throw new Error("Edit user: Sali holds every branch, yet All branches is not ticked on opening");
  await allRoleAll.click();
  await roleDialog.getByRole("checkbox", { name: "Douala" }).waitFor();
  await roleDialog.getByText(emptyMessage, { exact: true }).waitFor();
  const allTicked = await ticked(roleDialog);
  if (allTicked.length > 0) throw new Error(`Edit user: unticking Sali's All branches left ticked: ${allTicked.join(", ")}`);
  const allBoxes = await roleDialog.getByRole("checkbox").count();
  if (allBoxes < 4) throw new Error(`Edit user: expected All branches plus three branches, found ${allBoxes} checkboxes`);
  if (!(await saveRole.isDisabled())) throw new Error('Edit user: "Save user" is enabled after unticking All branches');
  log(`edit-user (sali, all branches): ${allBoxes} checkboxes, none ticked after unticking All branches, "${emptyMessage}" shown, Save user disabled`);
  await shot("edit-user-untick-all", {
    caption: "Edit user: unticking All branches for an all-branch driver ticks no branch and holds Save user",
    highlight: roleDialog,
  });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: t("Abandonner", "Discard"), exact: true }).click();
  await roleDialog.waitFor({ state: "hidden" });

  await openChangeRole(targetRow);
  const roleAll = roleDialog.getByRole("checkbox", { name: allBranches });
  const yaounde = roleDialog.getByRole("checkbox", { name: "Yaoundé" });
  if ((await roleAll.getAttribute("aria-checked")) !== "false") throw new Error("Edit user: Patrice holds YDE only, yet All branches is ticked");
  if ((await yaounde.getAttribute("aria-checked")) !== "true") throw new Error("Edit user: Patrice's Yaoundé is not ticked on opening");
  await yaounde.click();
  await roleDialog.getByText(emptyMessage, { exact: true }).waitFor();
  const roleTicked = await ticked(roleDialog);
  if (roleTicked.length > 0) throw new Error(`Edit user: unticking Yaoundé left ticked: ${roleTicked.join(", ")}`);
  if ((await roleAll.getAttribute("aria-checked")) !== "false") throw new Error("Edit user: unticking the only branch widened to All branches");
  if (!(await saveRole.isDisabled())) throw new Error('Edit user: "Save user" is enabled with no branch chosen');
  log(`edit-user: nothing ticked after unticking Yaoundé, All branches unticked, "${emptyMessage}" shown, Save user disabled`);
  await shot("edit-user-no-branch", {
    caption: "Edit user: unticking Yaoundé leaves nothing ticked and Save user held",
    highlight: roleDialog,
  });

  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: t("Abandonner", "Discard"), exact: true }).click();
  await roleDialog.waitFor({ state: "hidden" });
  await quiet();
  if (commands.length > 0) throw new Error(`a command was sent with no branch chosen: ${commands.join(", ")}`);

  const [members, branches] = await Promise.all([apiGet("/v1/members"), apiGet("/v1/branches")]);
  const items = (members.body as { items: Array<{ username: string; branchScope: string[] | "ALL" }> }).items;
  const codes = new Map((branches.body as { items: Array<{ id: string; code: string }> }).items.map((b) => [b.id, b.code]));
  const scopeOf = (username: string) => {
    const member = items.find((m) => m.username === username);
    return member?.branchScope === "ALL" ? "ALL" : (member?.branchScope ?? []).map((id) => codes.get(id) ?? id);
  };
  const patrice = scopeOf("patrice");
  const sali = scopeOf("sali");
  if (JSON.stringify(patrice) !== JSON.stringify(["YDE"])) throw new Error(`GET /v1/members: patrice's scope is ${JSON.stringify(patrice)}, expected ["YDE"]`);
  if (sali !== "ALL") throw new Error(`GET /v1/members: sali's scope is ${JSON.stringify(sali)}, expected "ALL"`);
  log(`api cross-check: patrice branchScope ${JSON.stringify(patrice)}, sali ${JSON.stringify(sali)}; POSTs to /v1/commands: ${commands.length}`);
};

export default flow;
