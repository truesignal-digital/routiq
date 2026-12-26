/**
 * A vehicle's printed code opens that vehicle after sign-in (#768): on a phone
 * nobody has used, through choosing a PIN, and for the next person on a shared
 * phone. A code from another company says whose link it is.
 *
 * Hervé (technician) is reset to his seeded PIN, chooses 905173 in the app and
 * is put back on the seeded one at the end, so other flows still sign in.
 * Run: pnpm verify drive flow:scan-vehicle --role admin --lang en --viewport 390x844
 */
import { randomUUID } from "node:crypto";
import { resolveAccount, type DemoAccount } from "../accounts.js";
import { mustCommand, readAs } from "../arrange.js";
import { signOutThroughNameMenu, type DriveScript, typeSignIn } from "../browser.js";

const SESSIONS_KEY = "routiq.sessions.v1";
const CHOSEN = "905173";

const script: DriveScript = async ({ page, state, quiet, shot, t, log, apiGet, expectRefusal }) => {
  const newcomer = resolveAccount("technician");
  const colleague = resolveAccount("finance");
  const outsider = resolveAccount("passenger-admin");

  const list = (await apiGet("/v1/assets")).body as { items: { id: string; assetCode: string; registrationNumber: string | null }[] };
  const vehicle = list.items.find((row) => row.registrationNumber !== null);
  if (vehicle === undefined) throw new Error("GET /v1/assets lists no vehicle with a plate");
  const code = `/assets/${vehicle.id}?company=${newcomer.workspace}`;

  const members = (await readAs(state, "admin", "/v1/members")).body as { items: { principalId: string; username: string }[] };
  const member = members.items.find((row) => row.username === newcomer.username);
  if (member === undefined) throw new Error(`GET /v1/members has no ${newcomer.username}`);
  await mustCommand(state, "admin", "reset-member-pin", { principalId: member.principalId, pin: newcomer.pin });

  const someoneElse = page.getByRole("button", { name: t("Autre personne", "Someone else"), exact: true });
  const username = page.getByLabel(t("Identifiant", "Username"), { exact: true });
  // What the camera does: a cold load of the address, not a link inside the app.
  const scan = async () => {
    await page.goto(new URL(code, state.urls.web).href);
    await someoneElse.or(username).first().waitFor({ timeout: 60_000 });
  };
  const signIn = async (who: DemoAccount) => {
    await username.fill(who.username);
    await page.getByLabel(t("Code PIN", "PIN code"), { exact: true }).fill(who.pin);
    await page.getByRole("button", { name: t("Se connecter", "Sign in"), exact: true }).click();
  };
  const vehicleOpens = async () => {
    await page.waitForURL((url) => url.pathname + url.search === code, { timeout: 30_000 });
    await page.getByRole("heading", { level: 1, name: vehicle.assetCode }).waitFor({ timeout: 30_000 });
    await quiet();
  };

  // 1. A phone nobody has used, and a PIN someone else set.
  await signOutThroughNameMenu(page);
  await page.evaluate((key) => localStorage.removeItem(key), SESSIONS_KEY);
  await scan();
  const company = page.getByText(newcomer.workspace, { exact: true });
  await company.waitFor();
  await shot("new-phone", { caption: "A vehicle's code scanned on a new phone: the company is already filled in", highlight: company });
  await signIn(newcomer);
  await page.waitForURL((url) => url.pathname === "/choose-pin", { timeout: 30_000 });
  await page.getByLabel(t("Code PIN actuel", "Current PIN"), { exact: true }).fill(newcomer.pin);
  await page.getByLabel(t("Nouveau code PIN", "New PIN"), { exact: true }).fill(CHOSEN);
  await page.getByLabel(t("Nouveau code PIN, encore une fois", "New PIN again"), { exact: true }).fill(CHOSEN);
  await shot("choose-pin", { caption: "First sign-in: the technician chooses a PIN" });
  await page.getByRole("button", { name: t("Changer le code", "Change PIN"), exact: true }).click();
  await vehicleOpens();
  log(`${newcomer.username} scanned ${vehicle.assetCode} on a new phone, chose a PIN and landed on it`);
  await shot("vehicle-after-pin", { caption: "The scanned vehicle opens, not Home" });

  const token = await page.evaluate((key) => {
    const kept = JSON.parse(localStorage.getItem(key) ?? "{}") as { activeKey?: string; sessions?: Record<string, { token: string }> };
    return kept.sessions?.[kept.activeKey ?? ""]?.token;
  }, SESSIONS_KEY);
  const restored = await page.request.post(`${state.urls.api}/v1/commands/change-my-pin`, {
    headers: { authorization: `Bearer ${token ?? ""}` },
    data: {
      version: 1,
      envelope: { commandId: randomUUID(), idempotencyKey: `verify-${randomUUID()}`, origin: "HUMAN_UI" },
      payload: { currentPin: CHOSEN, newPin: newcomer.pin },
    },
  });
  if (!restored.ok()) throw new Error(`change-my-pin answered ${restored.status()}: ${await restored.text()}`);

  // 2. Someone else picks up the same phone.
  await signOutThroughNameMenu(page);
  await scan();
  await someoneElse.click();
  await signIn(colleague);
  await vehicleOpens();
  log(`${colleague.username} scanned it on the same phone and landed on it too`);
  await shot("vehicle-next-person", { caption: "A colleague scans it on the same phone and gets the same vehicle" });

  // 3. Someone from another company.
  expectRefusal({ status: 404, url: new RegExp(`/v1/assets/${vehicle.id}`) });
  await signOutThroughNameMenu(page);
  await scan();
  await typeSignIn(page, outsider);
  const refusal = page.getByText(t("Ce lien est celui d'une autre entreprise.", "This link is for another company."));
  await refusal.waitFor({ timeout: 30_000 });
  await quiet();
  if ((await page.getByText(vehicle.assetCode).count()) !== 0) throw new Error("another company's member sees the vehicle's code");
  log(`${outsider.username} of ${outsider.workspace} is told the link is another company's`);
  await shot("other-company", { caption: "Someone from another company is told the link is not theirs", highlight: refusal });
};

export default script;
