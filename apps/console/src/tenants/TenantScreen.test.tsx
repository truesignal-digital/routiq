import { TEMPLATE_CODES, TOGGLEABLE_MODULE_CODES } from "@routiq/contracts";
import { consoleCommand, type ConsoleChange, type ConsoleWorkspace } from "@routiq/contracts/console";
import { focusManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import type userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../i18n";
import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";
import { change, company } from "../test/company";
import { answers, button, callsTo, fakeServer, open, refusal, signedIn } from "../test/console";

const PAGE = "/companies/voyages-kamer";
const SETUP = "/v1/workspaces/voyages-kamer";
const CHANGES = `${SETUP}/changes`;
const ENABLE = "/v1/commands/enable-module";
const DISABLE = "/v1/commands/disable-module";
const REASON = "Demande du directeur";

let saved: ConsoleWorkspace;
let history: ConsoleChange[];

/** Saves what it is asked, so the page shows a switch as recorded only if it reads it again. */
const accept = (enabled: boolean) => (body: unknown) => {
  const { envelope, payload } = consoleCommand.parse(body);
  saved = {
    ...saved,
    modules: saved.modules.map((module) => (module.code === payload.moduleCode ? { ...module, enabled } : module)),
  };
  const known = history.some(({ commandId }) => commandId === envelope.commandId);
  if (!known) {
    const { commandId } = envelope;
    history = [
      change({ commandId, change: { kind: "module", code: payload.moduleCode, enabled }, reason: payload.reason }),
      ...history,
    ];
  }
  return { status: 200, body: { commandId: envelope.commandId } };
};

fakeServer();

beforeEach(() => {
  saved = company();
  history = [];
  answers["/v1/session"] = signedIn;
  answers[SETUP] = () => ({ status: 200, body: saved });
  answers[CHANGES] = () => ({ status: 200, body: { items: history, nextCursor: null } });
  answers[ENABLE] = accept(true);
  answers[DISABLE] = accept(false);
});

const moduleSwitch = (name: string) => screen.findByRole("switch", { name });
const isOn = (element: HTMLElement) => element.getAttribute("aria-checked") === "true";
const isHeld = (element: HTMLElement) => element.getAttribute("aria-disabled") === "true";
/** French puts no-break spaces around its punctuation; these compare the words. */
const plain = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ");
const names = (text: string, values: Record<string, string>) =>
  plain(Object.entries(values).reduce((filled, [key, value]) => filled.replace(`{${key}}`, value), text));
const lockWith = (over: Partial<ConsoleWorkspace["modules"][number]> & { code: string }) => {
  saved = { ...saved, modules: saved.modules.map((module) => (module.code === over.code ? { ...module, ...over } : module)) };
};

/** Coming back to the tab reads the page again. */
const comeBack = () =>
  act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });

async function askFor(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await moduleSwitch(name));
  return within(await screen.findByRole("dialog"));
}

describe("one company", () => {
  it("shows its name, type, code, agencies and modules, and nothing about money", async () => {
    history = [change()];
    open(PAGE);
    expect(await screen.findByRole("heading", { level: 1, name: "Voyages Kamer" })).toBeTruthy();
    expect(document.title).toBe("Voyages Kamer · Console ROUTIQ");
    expect(document.body.textContent).toContain(fr.types.PASSENGER_TRANSPORT);
    expect(plain(document.body.textContent)).toContain("Code : voyages-kamer");
    expect(document.body.textContent).toContain("Créée le 29 juillet 2026");
    expect(screen.getByText("Douala")).toBeTruthy();
    expect(within(screen.getByText("Yaoundé").closest("li") as HTMLElement).getByText(fr.company.agencies.inactive)).toBeTruthy();
    expect(isOn(await moduleSwitch(fr.modules.FINANCE.name))).toBe(true);
    expect(isOn(await moduleSwitch(fr.modules.INVENTORY.name))).toBe(false);
    expect(document.body.textContent).not.toMatch(/FCFA|XAF|\bprix\b|\btarif|\bforfait|\babonnement|\btotal/i);
    await act(() => i18n.changeLanguage("en-CM"));
    expect(await moduleSwitch(en.modules.FINANCE.name)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/FCFA|XAF|\bprice|\bplan\b|\bsubscription|\btotal/i);
  });

  it("says when no company has this code, and leads back to the list", async () => {
    answers[SETUP] = refusal(404, "WORKSPACE_NOT_FOUND");
    answers[CHANGES] = refusal(404, "WORKSPACE_NOT_FOUND");
    open(PAGE);
    expect(await screen.findByRole("heading", { name: fr.company.unknown.title })).toBeTruthy();
    expect(document.body.textContent).toContain("voyages-kamer");
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByRole("link", { name: fr.notFound.companies }).getAttribute("href")).toBe("/");
  });

  it("offers a retry when it cannot be read", async () => {
    answers[SETUP] = "offline";
    const user = open(PAGE);
    expect((await screen.findByRole("alert")).textContent).toContain(fr.errors.UNREACHABLE);
    answers[SETUP] = { status: 200, body: saved };
    await user.click(button(fr.common.retry));
    expect(await moduleSwitch(fr.modules.FINANCE.name)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("keeps what it read when reading again fails, and says so", async () => {
    open(PAGE);
    await moduleSwitch(fr.modules.FINANCE.name);
    answers[SETUP] = "offline";
    await comeBack();
    expect((await screen.findByRole("alert")).textContent).toContain(fr.errors.UNREACHABLE);
    expect(await moduleSwitch(fr.modules.FINANCE.name)).toBeTruthy();
  });

  it("lists who changed what and why, more on request", async () => {
    answers[CHANGES] = { status: 200, body: { items: [change()], nextCursor: "older" } };
    answers[`${CHANGES}?cursor=older`] = {
      status: 200,
      body: {
        items: [change({ by: null, reason: null, change: { kind: "preset", code: "TRUCKING", enabled: false } })],
        nextCursor: null,
      },
    };
    const user = open(PAGE);
    expect(await screen.findByText("Module Finances activé")).toBeTruthy();
    expect(screen.getByText(REASON)).toBeTruthy();
    expect(screen.getByText(/^Awa Ndongo · 24 décembre 2026/)).toBeTruthy();
    await user.click(button(fr.company.changes.more));
    expect(await screen.findByText(names(fr.company.changes.typeRemoved, { type: fr.types.TRUCKING }))).toBeTruthy();
    expect(screen.getByText(fr.company.changes.noReason)).toBeTruthy();
    expect(screen.getByText(new RegExp(`^${fr.company.changes.commandLine} · `))).toBeTruthy();
    expect(screen.queryByRole("button", { name: fr.company.changes.more })).toBeNull();
  });
});

describe("a module switch", () => {
  it("names the company and the module it changes, then reads the change back", async () => {
    const user = open(PAGE);
    const dialog = await askFor(user, fr.modules.INVENTORY.name);
    expect(plain(dialog.getByRole("heading").textContent)).toBe(
      names(fr.switch.on.title, { module: fr.modules.INVENTORY.name, company: "Voyages Kamer" }),
    );
    expect(plain(dialog.getByText(/^Code/).textContent)).toBe("Code : voyages-kamer");
    expect(dialog.getByText(fr.switch.reasonHint)).toBeTruthy();
    expect(dialog.getByLabelText(fr.switch.reason).getAttribute("aria-required")).toBe("true");
    expect(callsTo(ENABLE)).toHaveLength(0);

    await user.type(dialog.getByLabelText(fr.switch.reason), REASON);
    await user.click(dialog.getByRole("button", { name: "Activer Stock" }));
    expect(await screen.findByText(/^Enregistré : activé par Awa Ndongo le 24 décembre 2026 à \d\d:\d\d\.$/)).toBeTruthy();
    expect(callsTo(ENABLE)).toHaveLength(1);
    expect(callsTo(DISABLE)).toHaveLength(0);
    expect(callsTo(ENABLE)[0]?.body).toMatchObject({
      version: 3,
      payload: { workspaceSlug: "voyages-kamer", moduleCode: "INVENTORY", reason: REASON },
    });
    expect(isOn(await moduleSwitch(fr.modules.INVENTORY.name))).toBe(true);
    expect(screen.getByText("Module Stock activé")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("asks for a reason every time, on and off, for every module", async () => {
    const user = open(PAGE);
    for (const [index, { code, enabled }] of company().modules.entries()) {
      const dialog = await askFor(user, fr.modules[code].name);
      const words = enabled ? fr.switch.off : fr.switch.on;
      await user.click(dialog.getByRole("button", { name: names(words.confirm, { module: fr.modules[code].name }) }));
      expect(await dialog.findByText(fr.form.errors.required), code).toBeTruthy();
      await user.type(dialog.getByLabelText(fr.switch.reason), "   ");
      expect(dialog.getByText(fr.form.errors.required), code).toBeTruthy();
      await user.click(dialog.getByRole("button", { name: words.cancel }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(isOn(await moduleSwitch(fr.modules[code].name)), `${index} ${code}`).toBe(enabled);
    }
    expect(callsTo(ENABLE)).toHaveLength(0);
    expect(callsTo(DISABLE)).toHaveLength(0);
  });

  it("does not move while another module holds it, and says what to do first", async () => {
    lockWith({ code: "FINANCE", lock: { code: "MODULE_STILL_REQUIRED", modules: ["INVENTORY", "PURCHASING"] } });
    lockWith({ code: "SCHEDULING", enabled: false, lock: { code: "MODULE_DEPENDENCY_DISABLED", modules: ["ACTIVITIES"] } });
    const user = open(PAGE);
    for (const [name, why] of [
      [fr.modules.FINANCE.name, "Désactivez d'abord Stock et Achats, qui en ont besoin."],
      [fr.modules.SCHEDULING.name, "Activez d'abord Trajets : ce module en a besoin."],
    ] as const) {
      const held = await moduleSwitch(name);
      expect(isHeld(held), name).toBe(true);
      expect(plain(document.getElementById(held.getAttribute("aria-describedby") ?? "")?.textContent), name).toContain(why);
      await user.click(held);
      act(() => held.focus());
      await user.keyboard("{Enter} ");
      expect(document.activeElement, name).toBe(held);
      expect(screen.queryByRole("dialog"), name).toBeNull();
    }
  });

  it("is not there for a module that is always on", async () => {
    lockWith({ code: "ASSETS", lock: { code: "MODULE_ALWAYS_ON", modules: [] } });
    open(PAGE);
    const row = within((await screen.findByText(fr.modules.ASSETS.name)).closest("li") as HTMLElement);
    expect(row.getByText(fr.company.modules.lock.MODULE_ALWAYS_ON)).toBeTruthy();
    expect(row.queryByRole("switch")).toBeNull();
  });

  it("asks before it drops a reason somebody wrote, and starts empty the next time", async () => {
    const user = open(PAGE);
    const dialog = await askFor(user, fr.modules.INVENTORY.name);
    const reason = dialog.getByLabelText<HTMLTextAreaElement>(fr.switch.reason);
    await user.type(reason, REASON);
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: fr.switch.leave.stay }));
    await waitFor(() => expect(screen.queryByText(fr.switch.leave.body)).toBeNull());
    expect(reason.value).toBe(REASON);

    await user.click(await screen.findByRole("button", { name: fr.switch.on.cancel }));
    await user.click(await screen.findByRole("button", { name: fr.switch.leave.leave }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(callsTo(ENABLE)).toHaveLength(0);
    const again = await askFor(user, fr.modules.INVENTORY.name);
    expect(again.getByLabelText<HTMLTextAreaElement>(fr.switch.reason).value).toBe("");
  });

  it("says the change may be recorded when the server failed without refusing", async () => {
    answers[DISABLE] = refusal(500, "INTERNAL");
    const user = open(PAGE);
    const dialog = await askFor(user, fr.modules.FINANCE.name);
    await user.type(dialog.getByLabelText(fr.switch.reason), REASON);
    await user.click(dialog.getByRole("button", { name: "Désactiver Finances" }));
    expect((await dialog.findByRole("alert")).textContent).toContain(fr.switch.failed);
  });

  it("shows why the server refused, and the lock somebody else's change put on", async () => {
    const user = open(PAGE);
    const dialog = await askFor(user, fr.modules.FINANCE.name);
    await user.type(dialog.getByLabelText(fr.switch.reason), REASON);
    answers[DISABLE] = () => {
      lockWith({ code: "FINANCE", lock: { code: "MODULE_STILL_REQUIRED", modules: ["INVENTORY"] } });
      return refusal(409, "MODULE_STILL_REQUIRED");
    };
    await user.click(dialog.getByRole("button", { name: "Désactiver Finances" }));
    expect((await dialog.findByRole("alert")).textContent).toContain(fr.errors.MODULE_STILL_REQUIRED);
    await user.click(dialog.getByRole("button", { name: fr.switch.off.cancel }));
    await user.click(await screen.findByRole("button", { name: fr.switch.leave.leave }));
    await waitFor(async () => expect(isHeld(await moduleSwitch(fr.modules.FINANCE.name))).toBe(true));
    await waitFor(async () => expect(document.activeElement).toBe(await moduleSwitch(fr.modules.FINANCE.name)));
    expect(isOn(await moduleSwitch(fr.modules.FINANCE.name))).toBe(true);
    expect(screen.queryByText(/^Enregistré/)).toBeNull();
  });

  it("sends the same change again when the answer got lost, and a new one when the reason changed", async () => {
    const save = accept(false);
    answers[DISABLE] = (body) => {
      save(body);
      return "offline";
    };
    const user = open(PAGE);
    const dialog = await askFor(user, fr.modules.FINANCE.name);
    await user.type(dialog.getByLabelText(fr.switch.reason), REASON);
    await user.click(dialog.getByRole("button", { name: "Désactiver Finances" }));
    expect((await dialog.findByRole("alert")).textContent).toContain(fr.switch.unanswered);
    // Another reason is another change, so the promise holds for the same one only.
    for (const words of [fr.switch.unanswered, fr.switch.failed]) expect(plain(words)).toContain("avec le même motif");
    for (const words of [en.switch.unanswered, en.switch.failed]) expect(words).toContain("with the same reason");
    // The page behind already reads "off"; the window still asks what it asked.
    await waitFor(async () => expect(history).toHaveLength(1));
    await user.click(await dialog.findByRole("button", { name: "Désactiver Finances" }));
    await waitFor(() => expect(callsTo(DISABLE)).toHaveLength(2));
    await dialog.findByRole("alert");
    await user.type(dialog.getByLabelText(fr.switch.reason), " général");
    answers[DISABLE] = save;
    await user.click(await dialog.findByRole("button", { name: "Désactiver Finances" }));
    expect(await screen.findByText(/^Enregistré : désactivé par Awa Ndongo/)).toBeTruthy();

    const keys = callsTo(DISABLE).map(({ body }) => consoleCommand.parse(body).envelope.idempotencyKey);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(callsTo(ENABLE)).toHaveLength(0);
  });

  it("does not claim a change it could not read back, and offers to read again", async () => {
    const user = open(PAGE);
    const dialog = await askFor(user, fr.modules.INVENTORY.name);
    await user.type(dialog.getByLabelText(fr.switch.reason), REASON);
    const readChanges = answers[CHANGES];
    answers[CHANGES] = "offline";
    await user.click(dialog.getByRole("button", { name: "Activer Stock" }));
    expect(await screen.findByText(fr.company.modules.notReadBack)).toBeTruthy();
    expect(screen.queryByText(/^Enregistré/)).toBeNull();
    if (readChanges) answers[CHANGES] = readChanges;
    await user.click(await screen.findByRole("button", { name: fr.company.modules.readAgain }));
    expect(await screen.findByText(/^Enregistré : activé par Awa Ndongo/)).toBeTruthy();
  });

  it("drops its confirmation once somebody else changed the module again", async () => {
    const user = open(PAGE);
    const dialog = await askFor(user, fr.modules.INVENTORY.name);
    await user.type(dialog.getByLabelText(fr.switch.reason), REASON);
    await user.click(dialog.getByRole("button", { name: "Activer Stock" }));
    expect(await screen.findByText(/^Enregistré : activé par Awa Ndongo/)).toBeTruthy();

    // Another module's change says nothing about this one.
    history = [change({ change: { kind: "module", code: "FINANCE", enabled: true } }), ...history];
    await comeBack();
    expect(await screen.findByText("Module Finances activé")).toBeTruthy();
    expect(screen.getByText(/^Enregistré : activé par Awa Ndongo/)).toBeTruthy();

    lockWith({ code: "INVENTORY", enabled: false });
    history = [change({ by: "Brice Fotso", change: { kind: "module", code: "INVENTORY", enabled: false } }), ...history];
    await comeBack();
    expect(await screen.findByText("Module Stock désactivé")).toBeTruthy();
    await waitFor(async () => expect(isOn(await moduleSwitch(fr.modules.INVENTORY.name))).toBe(false));
    expect(screen.queryByText(/^Enregistré/)).toBeNull();
    expect(screen.queryByText(fr.company.modules.notReadBack)).toBeNull();
    expect(screen.queryByRole("button", { name: fr.company.modules.readAgain })).toBeNull();
  });

  it("drops its confirmation when the switch moved again and the history cannot be read", async () => {
    const user = open(PAGE);
    const dialog = await askFor(user, fr.modules.INVENTORY.name);
    await user.type(dialog.getByLabelText(fr.switch.reason), REASON);
    await user.click(dialog.getByRole("button", { name: "Activer Stock" }));
    expect(await screen.findByText(/^Enregistré : activé par Awa Ndongo/)).toBeTruthy();

    lockWith({ code: "INVENTORY", enabled: false });
    answers[CHANGES] = "offline";
    await comeBack();
    await waitFor(async () => expect(isOn(await moduleSwitch(fr.modules.INVENTORY.name))).toBe(false));
    expect(screen.queryByText(/^Enregistré/)).toBeNull();
    expect(screen.queryByText(fr.company.modules.notReadBack)).toBeNull();
    expect(screen.queryByRole("button", { name: fr.company.modules.readAgain })).toBeNull();
  });

  it("says so beside the switch when the switch itself could not be read back", async () => {
    const user = open(PAGE);
    const dialog = await askFor(user, fr.modules.INVENTORY.name);
    await user.type(dialog.getByLabelText(fr.switch.reason), REASON);
    const readSetup = answers[SETUP];
    answers[SETUP] = "offline";
    await user.click(dialog.getByRole("button", { name: "Activer Stock" }));
    expect(await screen.findByText("Module Stock activé")).toBeTruthy();
    expect(await screen.findByText(fr.company.modules.notReadBack)).toBeTruthy();
    expect(isOn(await moduleSwitch(fr.modules.INVENTORY.name))).toBe(false);
    if (readSetup) answers[SETUP] = readSetup;
    await user.click(await screen.findByRole("button", { name: fr.company.modules.readAgain }));
    expect(await screen.findByText(/^Enregistré : activé par Awa Ndongo/)).toBeTruthy();
    expect(isOn(await moduleSwitch(fr.modules.INVENTORY.name))).toBe(true);
  });

  it("gives way to sign-in when the session ended", async () => {
    const user = open(PAGE);
    const dialog = await askFor(user, fr.modules.INVENTORY.name);
    await user.type(dialog.getByLabelText(fr.switch.reason), REASON);
    for (const path of ["/v1/session", SETUP, CHANGES, ENABLE]) answers[path] = refusal(401, "SESSION_REQUIRED");
    await user.click(dialog.getByRole("button", { name: "Activer Stock" }));
    expect(await screen.findByText(fr.signIn.ended)).toBeTruthy();
    expect(document.body.textContent).not.toContain("Voyages Kamer");
  });
});

describe("every module and type a company can have", () => {
  it.each(["fr-CM", "en-CM"])("has a name in %s", (language) => {
    const words = language === "fr-CM" ? fr : en;
    for (const code of TOGGLEABLE_MODULE_CODES) {
      expect(words.modules[code].name, code).toBeTruthy();
      expect(words.modules[code].about, code).toBeTruthy();
    }
    for (const code of TEMPLATE_CODES) expect(words.types[code], code).toBeTruthy();
  });
});
