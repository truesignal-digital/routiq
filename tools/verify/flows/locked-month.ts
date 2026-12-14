import { commandAs } from "../arrange.js";
import { openSidebar, type DriveScript } from "../browser.js";
import { apiEntries, listedEntryNumbers } from "../entries.js";

type Period = { periodCode: string; status: "OPEN" | "LOCKED"; rowVersion: number; entryCount: number };

/**
 * #741, the locked month, after `flow:excel-cross-month` (which locks the
 * repair's month and cancels the repair into the current month). Locks the
 * last month and the current month as Finance when they are open, then:
 * - the record form warns, before saving, that an entry dated in the locked
 *   last month will wait for a reopen (the hint needs the current month locked too);
 * - Finance and Direction: cancelling a current-month entry is refused with
 *   PERIOD_LOCKED, which says where to reopen the month;
 * - Accounting months counts every ledger entry of the current month: the
 *   posted list's rows plus the same-month reversals it folds into their
 *   originals, and the reversal of the last month's cancelled entry;
 * - Direction alone: reopens both months with a reason, and the dialog starts
 *   "The month takes entries again:". Run the director last.
 * Mutates the slot; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:locked-month --role finance|admin|director --lang en|fr
 */
const flow: DriveScript = async ({ page, account, t, nav, shot, quiet, log, apiGet, expectRefusal, state }) => {
  const readPeriods = async (): Promise<Period[]> => {
    const res = await apiGet("/v1/finance/periods");
    if (res.status !== 200) throw new Error(`GET /v1/finance/periods → ${res.status}`);
    return (res.body as { periods?: Period[] }).periods ?? [];
  };
  const current = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Douala" }).slice(0, 7);
  const before = new Date(`${current}-01T00:00:00Z`);
  before.setUTCMonth(before.getUTCMonth() - 1);
  const last = before.toISOString().slice(0, 7);
  const wrong: string[] = [];

  // Both months locked, through the real command as Finance (whose job it is).
  for (const code of [last, current]) {
    const period = (await readPeriods()).find((row) => row.periodCode === code);
    if (period?.status === "LOCKED") continue;
    const lock = await commandAs(state, "finance", "lock-period", { periodCode: code }, period?.rowVersion);
    log(`arranged: lock-period ${code} as Finance → ${lock.status}`);
    if (lock.status !== 200) throw new Error(`lock-period ${code} → ${lock.status} ${JSON.stringify(lock.body)}`);
  }

  // The record form's hint, before saving.
  await nav("/finance/record");
  const form = page.getByRole("dialog", { name: t("Saisir une écriture", "Record an entry") });
  await form.waitFor();
  const date = form.getByLabel("Date", { exact: true });
  const [year, month] = last.split("-");
  await date.fill(`10/${month}/${year}`);
  await date.blur();
  const hintText = t(
    "Le mois de cette date est verrouillé : l'écriture attendra sa réouverture dans « Mois comptables » (Direction).",
    "The month of this date is locked: the entry will wait until it is reopened in Accounting months (Director).",
  );
  const hint = form.getByText(hintText, { exact: true });
  const hintShown = await hint.waitFor({ timeout: 5_000 }).then(
    () => true,
    () => false,
  );
  await shot("locked-month-hint", {
    caption: `${account.displayName} dates an entry 10/${month}/${year}: the form says it will wait for the month to reopen`,
    ...(hintShown ? { highlight: hint } : {}),
  });
  log(`record form, date 10/${month}/${year}: hint shown ${hintShown}`);
  if (!hintShown) wrong.push(`no locked-month hint on the record form for ${account.role}`);
  await page.keyboard.press("Escape");

  // PERIOD_LOCKED, where a role may cancel an entry.
  if (account.role === "FINANCE" || account.role === "DIRECTOR") {
    const target = (await apiEntries(apiGet, `status=POSTED&periodCode=${current}`)).find((entry) => entry.reversesEntryId === null);
    if (target === undefined) throw new Error(`no POSTED entry in ${current} to try to cancel`);
    expectRefusal({ status: 409, url: /\/v1\/commands\/reverse-entry$/ });
    await nav("/finance/entries");
    await page.getByRole("button", { name: target.entryNumber, exact: true }).first().click();
    const panel = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: target.entryNumber }) });
    const cancel = t("Annuler l'écriture", "Cancel entry");
    await panel.getByRole("button", { name: cancel, exact: true }).click();
    const cancelForm = page.getByRole("dialog", { name: cancel });
    await cancelForm.getByRole("radio", { name: t("Saisie en double", "Entered twice") }).click();
    const refused = page.waitForResponse((res) => /\/v1\/commands\/reverse-entry$/.test(res.url()));
    await cancelForm.getByRole("button", { name: cancel, exact: true }).click();
    const response = await refused;
    const body = (await response.json().catch(() => ({}))) as { code?: string; error?: { code?: string } };
    const code = body.code ?? body.error?.code;
    const message = t(
      "Ce mois est verrouillé. Il faut d'abord le rouvrir dans « Mois comptables » (Direction).",
      "This month is locked. It must first be reopened in Accounting months (Director).",
    );
    const shown = page.getByText(message, { exact: true }).first();
    const messageShown = await shown.waitFor({ timeout: 5_000 }).then(
      () => true,
      () => false,
    );
    await shot("period-locked", {
      caption: `Cancelling ${target.entryNumber} while ${current} is locked: the refusal says where to reopen it`,
      ...(messageShown ? { highlight: shown } : {}),
    });
    log(`cancel ${target.entryNumber} → ${response.status()} ${code ?? JSON.stringify(body)}; message shown ${messageShown}`);
    if (response.status() !== 409 || code !== "PERIOD_LOCKED") wrong.push(`reverse-entry → ${response.status()} ${code ?? "no code"}, expected 409 PERIOD_LOCKED`);
    if (!messageShown) wrong.push(`the PERIOD_LOCKED message is not on screen: "${message}"`);
    const after = (await apiGet(`/v1/finance/entries/${target.id}`)).body as { status?: string };
    if (after.status !== "POSTED") wrong.push(`${target.entryNumber} is ${after.status ?? "?"} after the refused cancel`);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  }

  // Accounting months, which only Finance and Direction have: the current month's
  // count = its posted list, the reversal included.
  if (account.role !== "FINANCE" && account.role !== "DIRECTOR") {
    if (wrong.length > 0) throw new Error(`the locked month is wrong:\n- ${wrong.join("\n- ")}`);
    return;
  }
  const ledger = await apiEntries(apiGet, `status=LEDGER&periodCode=${current}`);
  const lastLedger = await apiEntries(apiGet, `status=LEDGER&periodCode=${last}`);
  const cancelledEarlier = lastLedger.filter((entry) => entry.status === "REVERSED").map((entry) => entry.id);
  const crossReversal = ledger.find((entry) => entry.reversesEntryId !== null && cancelledEarlier.includes(entry.reversesEntryId));
  await nav(`/finance/entries?periodCode=${current}&status=LEDGER`);
  await quiet();
  const listed = await listedEntryNumbers(page, t);
  const periodRow = (await readPeriods()).find((row) => row.periodCode === current);
  await (await openSidebar(page)).getByRole("link", { name: t("Mois comptables", "Accounting months"), exact: true }).click();
  await page.getByRole("heading", { level: 1, name: t("Mois comptables", "Accounting months") }).waitFor();
  await quiet();
  const row = page.getByRole("row").filter({ hasText: current });
  const countCell = row.getByText(/^\d+ (entries|entry|écritures|écriture)$/).first();
  const onScreen = Number(((await countCell.textContent()) ?? "").match(/^\d+/)?.[0] ?? Number.NaN);
  // The list folds a cancellation made in the same month into its original's row;
  // the month counts both entries, so add those reversals back.
  const folded = ledger.filter((entry) => entry.status === "REVERSED" && entry.cancelledBy?.postingPeriodCode === current).length;
  await shot("months-count", { caption: `Accounting months: ${current} counts ${onScreen} entries, as its posted list shows`, highlight: countCell });
  log(
    `${current}: months page ${onScreen}, API entryCount ${periodRow?.entryCount}, posted list ${listed.length} rows (API ${ledger.length}) + ${folded} same-month reversals folded into their rows; ` +
      `cross-month reversal ${crossReversal?.entryNumber ?? "none"} listed ${crossReversal === undefined ? "n/a" : listed.includes(crossReversal.entryNumber)}`,
  );
  if (onScreen !== periodRow?.entryCount || onScreen !== listed.length + folded || listed.length !== ledger.length) {
    wrong.push(`${current}: months page ${onScreen}, API ${periodRow?.entryCount}, list ${listed.length} + ${folded} folded, API list ${ledger.length}`);
  }
  if (crossReversal === undefined) wrong.push(`no reversal in ${current} of an entry cancelled from ${last} (run flow:excel-cross-month first)`);
  else if (!listed.includes(crossReversal.entryNumber)) wrong.push(`${crossReversal.entryNumber} is not in ${current}'s posted list`);

  // Direction reopens both months, newest first.
  if (account.role === "DIRECTOR") {
    const reopenLabel = t("Rouvrir la période", "Reopen period");
    const opening = t("Le mois reçoit de nouveau des écritures :", "The month takes entries again:");
    for (const code of [current, last]) {
      const monthRow = page.getByRole("row").filter({ hasText: code });
      await monthRow.getByRole("button", { name: "Actions", exact: true }).click();
      await page.getByRole("menuitem", { name: reopenLabel, exact: true }).click();
      const dialog = page.getByRole("dialog", { name: reopenLabel });
      await dialog.waitFor();
      const description = (await dialog.locator("[data-slot='dialog-description']").first().textContent())?.trim() ?? "";
      log(`reopen ${code}: the dialog reads "${description}"`);
      if (!description.startsWith(opening)) wrong.push(`the reopen dialog reads "${description}", not "${opening}…"`);
      await dialog.getByLabel(t("Motif de la réouverture", "Reason for reopening")).fill("Proof 741: reopen after the batch");
      await shot(`reopen-${code}`, { caption: `Reopen ${code}: the dialog says what reopening allows`, highlight: dialog });
      await dialog.getByRole("button", { name: reopenLabel, exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await quiet();
    }
    const reopened = (await readPeriods()).filter((row) => row.periodCode === current || row.periodCode === last);
    log(`after reopen: ${reopened.map((row) => `${row.periodCode} ${row.status}`).join(", ")}`);
    if (reopened.some((row) => row.status !== "OPEN")) wrong.push(`not reopened: ${JSON.stringify(reopened)}`);
  }

  if (wrong.length > 0) throw new Error(`the locked month is wrong:\n- ${wrong.join("\n- ")}`);
};

export default flow;
