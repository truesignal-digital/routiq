import { randomUUID } from "node:crypto";
import { mustCommand, readAs } from "../arrange.js";
import type { DriveScript } from "../browser.js";

/**
 * #741: an entry outside the viewer's branches reads as "does not exist or is
 * outside your branches", with no retry. Direction records a Yaoundé expense
 * (the seed has none); the Douala cashier opens its address directly.
 * Mutates the slot (one YDE entry per run).
 * Run: pnpm verify drive flow:out-of-branch-entry --role cashier --lang en
 */
const flow: DriveScript = async ({ page, state, account, t, nav, shot, quiet, log, apiGet }) => {
  if (account.branches === "ALL") throw new Error(`run as an account limited to some branches (cashier), not ${account.username}`);
  const existing = await readAs(state, "director", "/v1/finance/entries?branch=YDE");
  let entryId = ((existing.body as { entries?: Array<{ id: string; counterpartyName: string | null }> }).entries ?? []).find((e) =>
    e.counterpartyName?.startsWith("Proof-741-YDE"),
  )?.id;
  if (entryId === undefined) {
    entryId = randomUUID();
    await mustCommand(state, "director", "record-expense", {
      entryId,
      branchCode: "YDE",
      categoryCode: "PARKING",
      economicDate: new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Douala" }),
      counterpartyName: "Proof-741-YDE",
      amountMinor: 5_000,
      currency: "XAF",
      paymentMethod: "CASH",
      postings: [{ amountMinor: 5_000 }],
    });
  }
  const owner = await readAs(state, "director", `/v1/finance/entries/${entryId}`);
  log(`YDE entry ${(owner.body as { entryNumber?: string }).entryNumber ?? "?"} (${entryId}); Direction reads it → ${owner.status}`);
  const mine = await apiGet(`/v1/finance/entries/${entryId}`);
  log(`as ${account.username}: GET /v1/finance/entries/${entryId} → ${mine.status}`);

  await nav(`/finance/entries/${entryId}`);
  const message = t("Cette écriture n'existe pas ou n'est pas dans vos agences.", "This entry does not exist or is outside your branches.");
  const shown = page.getByText(message, { exact: true });
  const ok = await shown.waitFor({ timeout: 10_000 }).then(
    () => true,
    () => false,
  );
  await quiet();
  const retries = await page.getByRole("button", { name: t("Réessayer", "Try again") }).count();
  await shot("out-of-branch", { caption: `The ${account.username} sees: ${message}`, ...(ok ? { highlight: shown } : {}) });
  const wrong: string[] = [];
  if (mine.status !== 404) wrong.push(`the API answers ${mine.status} to ${account.username}, expected 404`);
  if (!ok) wrong.push(`"${message}" is not on the page`);
  if (retries > 0) wrong.push(`${retries} retry button(s) on the page`);
  if (wrong.length > 0) throw new Error(`out-of-branch entry is wrong:\n- ${wrong.join("\n- ")}`);
};

export default flow;
