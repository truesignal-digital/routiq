import { commandAs } from "../arrange.js";
import type { DriveScript } from "../browser.js";

type Period = { periodCode: string; status: "OPEN" | "LOCKED"; rowVersion: number };

/**
 * #782, the record form's late-posting hint. On a fresh seed, locks last month
 * as Finance and leaves the current month open, then: an entry dated in last
 * month says it will be posted in the current month as a late posting, and an
 * entry dated in the current month shows no locked-month hint. Run before
 * `locked-month` (which locks the current month too).
 * Mutates the slot (one lock-period); reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:late-month-hint --role finance|admin|director --lang en|fr
 */
const flow: DriveScript = async ({ page, account, t, nav, shot, log, apiGet, state, lang }) => {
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

  const periods = await readPeriods();
  if (periods.find((row) => row.periodCode === current)?.status === "LOCKED") {
    throw new Error(`${current} is locked; reseed the slot (pnpm verify up --reseed) and run this flow before locked-month`);
  }
  const lastRow = periods.find((row) => row.periodCode === last);
  if (lastRow?.status !== "LOCKED") {
    const lock = await commandAs(state, "finance", "lock-period", { periodCode: last }, lastRow?.rowVersion);
    log(`arranged: lock-period ${last} as Finance → ${lock.status}`);
    if (lock.status !== 200) throw new Error(`lock-period ${last} → ${lock.status} ${JSON.stringify(lock.body)}`);
  }

  const [curYear, curMonth] = current.split("-");
  const inWords = (periodCode: string): string => {
    const [y, m] = periodCode.split("-");
    return new Date(Date.UTC(Number(y), Number(m) - 1, 1)).toLocaleDateString(lang === "fr" ? "fr-FR" : "en-GB", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  };
  const monthWords = inWords(current);
  const lastWords = inWords(last);
  const lateText = t(
    `Mois clôturé : ${lastWords}. L'écriture comptera en ${monthWords}. Pour la compter en ${lastWords}, la Direction doit d'abord rouvrir ce mois dans « Mois comptables ».`,
    `${lastWords} is closed. The entry will count in ${monthWords}. To count it in ${lastWords}, the Director must first open that month again in Accounting months.`,
  );
  const waitText = t(
    `Mois clôturé : ${lastWords}. L'écriture attendra que la Direction rouvre ce mois dans « Mois comptables ».`,
    `${lastWords} is closed. The entry will wait until the Director opens it again in Accounting months.`,
  );

  await nav("/finance/record");
  const form = page.getByRole("dialog", { name: t("Saisir une écriture", "Record an entry") });
  await form.waitFor();
  await form.getByText(t("Plus de détails (facultatif)", "More details (optional)")).click();
  const date = form.getByLabel("Date", { exact: true });

  const [year, month] = last.split("-");
  await date.fill(`10/${month}/${year}`);
  await date.blur();
  const late = form.getByText(lateText, { exact: true });
  const lateShown = await late.waitFor({ timeout: 5_000 }).then(() => true, () => false);
  await shot("late-month-hint", {
    caption: `${account.displayName} dates an entry 10/${month}/${year} while only that month is locked: the form says it will count in ${monthWords}`,
    ...(lateShown ? { highlight: late } : {}),
  });
  log(`date 10/${month}/${year}: late-posting hint shown ${lateShown}`);
  if (!lateShown) wrong.push(`no late-posting hint naming ${monthWords} for ${account.role}`);
  if ((await form.getByText(waitText, { exact: true }).count()) > 0) wrong.push("the form says the entry will wait, but the current month is open");

  await date.fill(`10/${curMonth}/${curYear}`);
  await date.blur();
  await page.waitForTimeout(500);
  const anyHint = (await form.getByText(lateText, { exact: true }).count()) + (await form.getByText(waitText, { exact: true }).count());
  await shot("current-month-no-hint", { caption: `Dated 10/${curMonth}/${curYear}, an open month: no locked-month hint` });
  log(`date 10/${curMonth}/${curYear}: locked-month hints shown ${anyHint}`);
  if (anyHint > 0) wrong.push("a locked-month hint shows for a date in the open current month");
  await page.keyboard.press("Escape");

  if (wrong.length > 0) throw new Error(`the late-posting hint is wrong:\n- ${wrong.join("\n- ")}`);
};

export default flow;
