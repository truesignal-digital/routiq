import { randomUUID } from "node:crypto";
import { commandAs, mustCommand, readAs } from "../arrange.js";
import { openSidebar, type DriveContext, type DriveScript } from "../browser.js";
import { apiEntries, listedEntryNumbers } from "../entries.js";
import { monthInWords } from "../money.js";
import { openListRow } from "../list-row.js";

type Period = { periodCode: string; status: "OPEN" | "LOCKED"; rowVersion: number; entryCount: number };

/**
 * #741, the locked month. Stands alone on a fresh seed (#784): through the real
 * commands as Finance, while the months are open, it records a 25,000 FCFA fuel
 * expense dated today when the current month has no POSTED entry to cancel, and,
 * when no last-month entry is cancelled into the current month yet, records one
 * dated the 10th of last month, locks last month and cancels it. After
 * `flow:excel-cross-month` (which locks the repair's month and cancels the repair
 * into the current month) it reuses what that flow left. Locks the last month and
 * the current month as Finance when they are open, then:
 * - the record form warns, before saving, that an entry dated in the locked
 *   last month will wait for a reopen (the hint needs the current month locked too);
 * - Finance and Direction: cancelling a current-month entry is refused with
 *   PERIOD_LOCKED, which says where to reopen the month;
 * - Accounting months counts every ledger entry of the current month: the
 *   posted list's rows plus the same-month reversals it folds into their
 *   originals, and the reversal of the last month's cancelled entry;
 * - Direction alone: reopens both months with a reason, and the dialog starts
 *   "The month takes entries again:". Run the director last.
 * A run that fails reopens both months as Direction, so a failure never leaves the
 * slot locked; a passing Finance or Admin run leaves them locked for the director's.
 * Mutates the slot; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:locked-month --role finance|admin|director --lang en|fr
 */
const months = () => {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Douala" });
  const current = today.slice(0, 7);
  const before = new Date(`${current}-01T00:00:00Z`);
  before.setUTCMonth(before.getUTCMonth() - 1);
  return { today, current, last: before.toISOString().slice(0, 7) };
};

/** A run that fails part-way reopens what is locked, as Direction, so the slot is not left locked. */
const reopenAfterFailure = async ({ state, log }: DriveContext) => {
  const { current, last } = months();
  const read = await readAs(state, "director", "/v1/finance/periods");
  const periods = (read.body as { periods?: Period[] } | null)?.periods ?? [];
  for (const code of [current, last]) {
    const period = periods.find((row) => row.periodCode === code);
    if (period?.status !== "LOCKED") continue;
    const reopen = await commandAs(state, "director", "reopen-period", { periodCode: code, reason: "Verify flow locked-month failed: reopen" }, period.rowVersion);
    log(`cleanup after failure: reopen-period ${code} as Direction → ${reopen.status}`);
  }
};

const lockedMonth: DriveScript = async ({ page, account, t, nav, shot, quiet, log, apiGet, expectRefusal, state, lang }) => {
  const readPeriods = async (): Promise<Period[]> => {
    const res = await apiGet("/v1/finance/periods");
    if (res.status !== 200) throw new Error(`GET /v1/finance/periods → ${res.status}`);
    return (res.body as { periods?: Period[] }).periods ?? [];
  };
  const { today, current, last } = months();
  const wrong: string[] = [];

  // Arrangement through the real commands as Finance (whose job it is), so the flow
  // stands alone on a fresh seed (#784); after flow:excel-cross-month it reuses what that left.
  const asFinance = (route: string) => readAs(state, "finance", route);
  const periodOf = async (code: string) => (await readPeriods()).find((row) => row.periodCode === code);
  const record = async (economicDate: string, suffix: string) => {
    const entryId = randomUUID();
    await mustCommand(state, "finance", "record-expense", {
      entryId,
      branchCode: "DLA",
      categoryCode: "FUEL",
      economicDate,
      counterpartyName: `Proof-784-${suffix}`,
      amountMinor: 25_000,
      currency: "XAF",
      paymentMethod: "CASH",
      postings: [{ amountMinor: 25_000 }],
    });
    const recorded = (await asFinance(`/v1/finance/entries/${entryId}`)).body as { entryNumber?: string; status?: string };
    log(`arranged: record-expense 25000 XAF dated ${economicDate} as Finance → ${recorded.entryNumber ?? "?"} ${recorded.status ?? "?"}`);
    if (recorded.status !== "POSTED") throw new Error(`the arranged entry ${recorded.entryNumber ?? entryId} is ${recorded.status ?? "?"}, expected POSTED`);
    return entryId;
  };
  const lock = async (code: string) => {
    const period = await periodOf(code);
    if (period?.status === "LOCKED") return;
    const locked = await commandAs(state, "finance", "lock-period", { periodCode: code }, period?.rowVersion);
    log(`arranged: lock-period ${code} as Finance → ${locked.status}`);
    if (locked.status !== 200) throw new Error(`lock-period ${code} → ${locked.status} ${JSON.stringify(locked.body)}`);
  };
  const crossReversalExists = async () => {
    const cancelled = (await apiEntries(asFinance, `status=LEDGER&periodCode=${last}`)).filter((entry) => entry.status === "REVERSED").map((entry) => entry.id);
    return (await apiEntries(asFinance, `status=LEDGER&periodCode=${current}`)).some(
      (entry) => entry.reversesEntryId !== null && cancelled.includes(entry.reversesEntryId),
    );
  };

  // (a) A POSTED entry of the current month for Finance and Direction to try to cancel.
  const cancellable = (await apiEntries(asFinance, `status=POSTED&periodCode=${current}`)).some((entry) => entry.reversesEntryId === null);
  if (!cancellable && (await periodOf(current))?.status !== "LOCKED") await record(today, "this-month");
  // (b) A last-month entry cancelled into the current month, as flow:excel-cross-month leaves:
  // recorded while last month is open, then cancelled once it is locked.
  const needsCross = !(await crossReversalExists());
  const lastEntry = needsCross && (await periodOf(last))?.status !== "LOCKED" ? await record(`${last}-10`, "last-month") : undefined;
  await lock(last);
  if (needsCross && (await periodOf(current))?.status !== "LOCKED") {
    const original =
      lastEntry ?? (await apiEntries(asFinance, `status=POSTED&periodCode=${last}`)).find((entry) => entry.reversesEntryId === null)?.id;
    if (original === undefined) throw new Error(`no POSTED entry in ${last} to cancel into ${current}`);
    const { rowVersion } = (await asFinance(`/v1/finance/entries/${original}`)).body as { rowVersion?: number };
    const reversed = await commandAs(
      state,
      "finance",
      "reverse-entry",
      { reversalEntryId: randomUUID(), originalEntryId: original, reason: "Proof 784: cancelled into the current month" },
      rowVersion,
    );
    log(`arranged: reverse-entry of a ${last} entry while ${last} is locked, as Finance → ${reversed.status}`);
    if (reversed.status !== 200) throw new Error(`reverse-entry → ${reversed.status} ${JSON.stringify(reversed.body)}`);
  }
  await lock(current);

  // The record form's hint, before saving.
  await nav("/finance/record");
  const form = page.getByRole("dialog", { name: t("Saisir une écriture", "Record an entry") });
  await form.waitFor();
  await form.getByText(t("Plus de détails (facultatif)", "More details (optional)")).click();
  const date = form.getByLabel("Date", { exact: true });
  const [year, month] = last.split("-");
  await date.fill(`10/${month}/${year}`);
  await date.blur();
  const monthWords = new Date(Date.UTC(Number(year), Number(month) - 1, 1)).toLocaleDateString(
    lang === "fr" ? "fr-FR" : "en-GB",
    { month: "long", year: "numeric", timeZone: "UTC" },
  );
  const hintText = t(
    `Mois clôturé : ${monthWords}. L'écriture attendra que la Direction rouvre ce mois dans « Mois comptables ».`,
    `${monthWords} is closed. The entry will wait until the Director opens it again in Accounting months.`,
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
    if (target === undefined) throw new Error(`no POSTED entry in ${current} to try to cancel (it was locked before this run could record one)`);
    expectRefusal({ status: 409, url: /\/v1\/commands\/reverse-entry$/ });
    await nav("/finance/entries");
    await openListRow(page, target.entryNumber);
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
      "Ce mois est clôturé. La Direction doit d'abord le rouvrir dans « Mois comptables ».",
      "This month is closed. The Director must first open it again in Accounting months.",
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
    await cancelForm.getByRole("button", { name: t("Garder l'écriture", "Keep entry"), exact: true }).click();
    // The chosen reason counts as typed, so leaving asks first.
    await page.getByRole("button", { name: t("Abandonner", "Discard"), exact: true }).click();
    await cancelForm.waitFor({ state: "hidden" });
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
  const monthRowOf = (code: string) =>
    page.getByRole("row").filter({ hasText: new RegExp(`^${monthInWords(code, t("fr-FR", "en-GB"))}`, "i") });
  const row = monthRowOf(current);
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
  if (crossReversal === undefined) wrong.push(`no reversal in ${current} of an entry cancelled from ${last} (the arrangement cancels one when it finds none)`);
  else if (!listed.includes(crossReversal.entryNumber)) wrong.push(`${crossReversal.entryNumber} is not in ${current}'s posted list`);

  // Direction reopens both months, newest first.
  if (account.role === "DIRECTOR") {
    const reopenLabel = t("Rouvrir le mois", "Open the month again");
    const opening = t("Le mois reçoit de nouveau des écritures :", "The month takes entries again:");
    for (const code of [current, last]) {
      const monthRow = monthRowOf(code);
      const month = monthInWords(code, t("fr-FR", "en-GB"));
      await monthRow.getByRole("button", { name: "Actions", exact: true }).click();
      await page.getByRole("menuitem", { name: reopenLabel, exact: true }).click();
      const dialog = page.getByRole("dialog", { name: t(`Rouvrir ${month} ?`, `Open ${month} again?`) });
      await dialog.waitFor();
      const description = (await dialog.locator("[data-slot='dialog-description']").first().textContent())?.trim() ?? "";
      log(`reopen ${code}: the dialog reads "${description}"`);
      if (!description.startsWith(opening)) wrong.push(`the reopen dialog reads "${description}", not "${opening}…"`);
      await dialog.getByLabel(t("Pourquoi le rouvrir ?", "Why open it again?")).fill("Proof 741: reopen after the batch");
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

const flow: DriveScript = async (ctx) => {
  try {
    await lockedMonth(ctx);
  } catch (error) {
    await reopenAfterFailure(ctx).catch((cleanup: unknown) => ctx.log(`cleanup after failure failed: ${String(cleanup)}`));
    throw error;
  }
};

export default flow;
