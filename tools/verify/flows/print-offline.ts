import type { DriveScript } from "../browser.js";

/**
 * A lost connection never leaves printing broken (#928, #942):
 *   A  the code of a paper cannot be fetched: Print says so; once it can, Print works, with no reload
 *   B  its code came in the background, then the connection went: a blank form still prints
 * The blocked files show up as failed requests; that is expected here.
 * Run: pnpm verify drive flow:print-offline --role director --lang en
 */
const flow: DriveScript = async ({ page, shot, log, nav, t }) => {
  const failures: string[] = [];
  const check = (ok: boolean, what: string) => {
    log(`${ok ? "PASS" : "FAIL"} ${what}`);
    if (!ok) failures.push(what);
  };
  let loads = 0;
  page.on("load", () => {
    loads += 1;
  });
  const arrived = new Set<string>();
  page.on("requestfinished", (request) => {
    const file = /\/(print-paper|trip-paper)[-.]/.exec(request.url())?.[1];
    if (file !== undefined) arrived.add(file);
  });
  await page.addInitScript(() => {
    window.print = () => undefined;
  });
  const press = () => page.getByRole("button", { name: new RegExp(`^${t("Imprimer", "Print")}`) }).first().click();
  const appears = (selector: string) =>
    page.locator(selector).first().waitFor({ state: "attached", timeout: 20_000 }).then(() => true, () => false);
  const openForms = async () => {
    await page.goto(new URL("/forms", page.url()).href);
    await page.getByRole("heading", { level: 1 }).waitFor();
  };

  const papers = /\/(print-paper|trip-paper)[-.][^/]*$/;
  await page.route(papers, (route) => route.abort("failed"));
  await openForms();
  const before = loads;
  await press();
  const said = page.getByText(t("n'a pas pu être préparé pour l'impression", "could not be prepared for printing"));
  check(await said.waitFor({ timeout: 20_000 }).then(() => true, () => false), "A: Print says the document could not be prepared");
  await shot("a-no-connection", { caption: "Without a connection, Print says it did not work" });
  await page.unroute(papers);
  await press();
  check((await appears("#print-root .paper")) && loads === before, "A: with the connection back, the same button prints, with no reload");

  arrived.clear();
  await openForms();
  const started = Date.now();
  while (arrived.size < 2 && Date.now() - started < 90_000) await page.waitForTimeout(250);
  check(arrived.size === 2, `B: the code of the papers came in the background (${Math.round((Date.now() - started) / 1000)} s)`);
  await page.waitForTimeout(1_000);
  await page.context().setOffline(true);
  await press();
  check(await appears("#print-root .paper"), "B: a blank form prints with no connection");
  await shot("b-offline", { caption: "No connection: the blank form still prints" });
  await page.context().setOffline(false);
  await nav("/");

  if (failures.length > 0) throw new Error(`printing after a lost connection failed:\n  ${failures.join("\n  ")}`);
};

export default flow;
