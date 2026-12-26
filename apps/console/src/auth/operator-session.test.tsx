import { focusManager } from "@tanstack/react-query";
import { createBrowserHistory } from "@tanstack/react-router";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { i18n } from "../i18n";
import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";
import { createAppRouter } from "../router";
import { createQueryClient } from "./session";

type Answer = { status: number; body?: unknown } | "offline";
type Call = { path: string; body: unknown };

const refusal = (status: number, code: string, retryAfterSeconds?: number): Answer => ({
  status,
  body: { error: { code, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) } },
});
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const signedIn = (): Answer => ({
  status: 200,
  body: { operator: { username: "awa", displayName: "Awa Ndongo" }, expiresAt: inMinutes(480) },
});
const NOBODY = refusal(401, "SESSION_REQUIRED");
const STEP = "step-value-kept-in-memory";
const LINK = "setup-link-token-0123456789abcdefghijklmnop";
const SECRET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const PASSWORD = "correct horse battery";

let answers: Record<string, Answer | (() => Answer)>;
let calls: Call[];
let client: ReturnType<typeof createQueryClient> | undefined;

function serve(url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const path = String(url);
  calls.push({ path, body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined });
  const planned = answers[path];
  const answer = typeof planned === "function" ? planned() : planned;
  if (answer === undefined) throw new Error(`no answer planned for ${path}`);
  if (answer === "offline") return Promise.reject(new TypeError("Failed to fetch"));
  return Promise.resolve(
    answer.body === undefined
      ? new Response(null, { status: answer.status })
      : Response.json(answer.body, { status: answer.status }),
  );
}

const callsTo = (path: string) => calls.filter((call) => call.path === path);

function open(address: string) {
  window.history.replaceState(null, "", address);
  const queries = createQueryClient();
  client = queries;
  render(<App client={queries} router={createAppRouter(createBrowserHistory())} />);
  return userEvent.setup();
}

const home = () => screen.findByRole("heading", { name: fr.home.greeting.replace("{name}", "Awa Ndongo") });
const passwordStep = () => screen.findByLabelText(fr.signIn.username);
const codeStep = () => screen.findByLabelText(fr.code.label);
const typed = (field: HTMLElement) => (field instanceof HTMLInputElement ? field.value : undefined);
const button = (name: string) => screen.getByRole("button", { name });

async function givePassword(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await passwordStep(), "awa");
  await user.type(screen.getByLabelText(fr.signIn.password), PASSWORD);
  await user.click(button(fr.signIn.continue));
}

async function giveCode(user: ReturnType<typeof userEvent.setup>, code = "123 456") {
  await user.type(await codeStep(), code);
  await user.click(button(fr.code.signIn));
}

beforeEach(async () => {
  calls = [];
  answers = {
    "/v1/session": NOBODY,
    "/v1/sign-in/password": () => ({ status: 200, body: { step: STEP, expiresAt: inMinutes(5) } }),
    "/v1/sign-in/code": () => {
      answers["/v1/session"] = signedIn;
      return signedIn();
    },
    "/v1/sign-out": () => {
      answers["/v1/session"] = NOBODY;
      return { status: 204 };
    },
    "/v1/setup/open": () => ({
      status: 200,
      body: { username: "awa", displayName: "Awa Ndongo", expiresAt: inMinutes(60) },
    }),
    "/v1/setup/password": {
      status: 200,
      body: { secret: SECRET, otpauthUri: `otpauth://totp/ROUTIQ:awa?secret=${SECRET}&issuer=ROUTIQ` },
    },
    "/v1/setup/code": () => {
      answers["/v1/session"] = signedIn;
      return signedIn();
    },
  };
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(serve));
  await i18n.changeLanguage("fr-CM");
});

afterEach(() => {
  cleanup();
  client?.clear();
  focusManager.setFocused(undefined);
  vi.unstubAllGlobals();
});

describe("the protected pages", () => {
  it("never show without a session: sign-in does", async () => {
    let shown = false;
    const watcher = new MutationObserver(() => {
      shown ||= document.querySelector("nav") !== null;
    });
    watcher.observe(document.body, { childList: true, subtree: true });
    open("/");
    await passwordStep();
    watcher.disconnect();
    expect(shown).toBe(false);
    expect(window.location.pathname).toBe("/sign-in");
    expect(screen.queryByText(fr.signIn.ended)).toBeNull();
    expect(screen.getByText(fr.brand.badge)).toBeTruthy();
  });

  it("say so and offer a retry when the console does not answer", async () => {
    answers["/v1/session"] = "offline";
    const user = open("/");
    expect((await screen.findByRole("alert")).textContent).toContain(fr.errors.UNREACHABLE);
    answers["/v1/session"] = signedIn;
    await user.click(button(fr.common.retry));
    expect(await home()).toBeTruthy();
  });

  it("treat an answer outside the contract as no answer, not as a session", async () => {
    answers["/v1/session"] = { status: 200, body: { operator: { username: "awa" } } };
    open("/");
    expect((await screen.findByRole("alert")).textContent).toContain(fr.errors.UNREACHABLE);
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("give way to sign-in, with the reason, when the session ends mid-use", async () => {
    answers["/v1/session"] = signedIn;
    open("/");
    await home();
    answers["/v1/session"] = NOBODY;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(await screen.findByText(fr.signIn.ended)).toBeTruthy();
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("leave nothing readable after sign-out", async () => {
    answers["/v1/session"] = signedIn;
    const user = open("/");
    await home();
    await client?.fetchQuery({ queryKey: ["anything"], queryFn: () => Promise.resolve("read while signed in") });
    await user.click(button(fr.shell.signOut));
    await passwordStep();
    expect(callsTo("/v1/sign-out")).toHaveLength(1);
    expect(client?.getQueryData(["anything"])).toBeUndefined();
    expect(client?.getQueryData(["session"]) ?? null).toBeNull();
    expect(document.body.textContent).not.toContain("Awa Ndongo");
    expect(screen.queryByText(fr.signIn.ended)).toBeNull();
  });

  it("stay open, with an error, when sign-out does not reach the server", async () => {
    answers["/v1/session"] = signedIn;
    answers["/v1/sign-out"] = "offline";
    const user = open("/");
    await home();
    await user.click(button(fr.shell.signOut));
    expect((await screen.findByRole("alert")).textContent).toContain(fr.errors.UNREACHABLE);
    expect(await home()).toBeTruthy();
  });
});

describe("sign-in", () => {
  it("needs the code as well: a right password alone opens nothing", async () => {
    const user = open("/sign-in");
    await givePassword(user);
    expect(document.activeElement).toBe(await codeStep());
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(callsTo("/v1/sign-in/code")).toHaveLength(0);

    await giveCode(user);
    expect(await home()).toBeTruthy();
    expect(callsTo("/v1/sign-in/code")[0]?.body).toEqual({ step: STEP, code: "123456" });
    expect(window.location.pathname).toBe("/");
  });

  it("gives one answer for a refused password and keeps the username", async () => {
    answers["/v1/sign-in/password"] = refusal(401, "SIGN_IN_REFUSED");
    const user = open("/sign-in");
    await givePassword(user);
    expect((await screen.findByRole("alert")).textContent).toContain(fr.errors.SIGN_IN_REFUSED);
    expect(typed(screen.getByLabelText(fr.signIn.username))).toBe("awa");
    expect(typed(screen.getByLabelText(fr.signIn.password))).toBe("");
    expect(document.activeElement).toBe(screen.getByLabelText(fr.signIn.password));
  });

  it("keeps a wrong code on the code step, to try again", async () => {
    const accept = answers["/v1/sign-in/code"];
    answers["/v1/sign-in/code"] = refusal(401, "CODE_REFUSED");
    const user = open("/sign-in");
    await givePassword(user);
    await giveCode(user, "000000");
    expect((await screen.findByRole("alert")).textContent).toContain(fr.errors.CODE_REFUSED);
    expect(typed(await codeStep())).toBe("");
    expect(document.activeElement).toBe(await codeStep());
    if (accept) answers["/v1/sign-in/code"] = accept;
    await giveCode(user);
    expect(await home()).toBeTruthy();
  });

  it("asks for six digits before it calls the server", async () => {
    const user = open("/sign-in");
    await givePassword(user);
    await giveCode(user, "12345");
    expect(await screen.findByText(fr.code.invalid)).toBeTruthy();
    expect(callsTo("/v1/sign-in/code")).toHaveLength(0);
  });

  it("returns to the password when the server says the step expired", async () => {
    answers["/v1/sign-in/code"] = refusal(401, "STEP_EXPIRED");
    const user = open("/sign-in");
    await givePassword(user);
    await giveCode(user);
    expect((await screen.findByRole("alert")).textContent).toContain(fr.errors.STEP_EXPIRED);
    expect(typed(await passwordStep())).toBe("awa");
    expect(document.activeElement).toBe(screen.getByLabelText(fr.signIn.password));
  });

  it("keeps the keyboard in the form after a failure on the server", async () => {
    answers["/v1/sign-in/password"] = { status: 500, body: {} };
    const user = open("/sign-in");
    await givePassword(user);
    expect((await screen.findByRole("alert")).textContent).toContain(fr.errors.UNREACHABLE);
    expect(document.activeElement).toBe(screen.getByLabelText(fr.signIn.password));
  });

  it("returns to the password when the five minutes pass on the code step", async () => {
    answers["/v1/sign-in/password"] = () => ({
      status: 200,
      body: { step: STEP, expiresAt: new Date(Date.now() + 1_500).toISOString() },
    });
    const user = open("/sign-in");
    await givePassword(user);
    await codeStep();
    expect((await screen.findByRole("alert")).textContent).toContain(fr.errors.STEP_EXPIRED);
    expect(await passwordStep()).toBeTruthy();
    expect(callsTo("/v1/sign-in/code")).toHaveLength(0);
  });

  it("says for how many minutes an account is locked", async () => {
    answers["/v1/sign-in/code"] = refusal(423, "ACCOUNT_LOCKED", 841);
    const user = open("/sign-in");
    await givePassword(user);
    await giveCode(user);
    expect((await screen.findByRole("alert")).textContent).toContain("15 minutes");
    expect(await passwordStep()).toBeTruthy();
  });

  it("says who can help when the account is closed", async () => {
    answers["/v1/sign-in/code"] = refusal(423, "ACCOUNT_CLOSED");
    const user = open("/sign-in");
    await givePassword(user);
    await giveCode(user);
    expect((await screen.findByRole("alert")).textContent).toContain(fr.errors.ACCOUNT_CLOSED);
    expect(await passwordStep()).toBeTruthy();
  });

  it("goes straight to the app for someone already signed in", async () => {
    answers["/v1/session"] = signedIn;
    open("/sign-in");
    expect(await home()).toBeTruthy();
  });

  it("writes nothing about it to the browser's storage", async () => {
    const user = open("/sign-in");
    await givePassword(user);
    await giveCode(user);
    await home();
    const kept = JSON.stringify([{ ...localStorage }, { ...sessionStorage }]);
    for (const value of [STEP, PASSWORD, "awa", "Awa", "123456"]) expect(kept).not.toContain(value);
    expect(sessionStorage).toHaveLength(0);
  });
});

describe("account setup", () => {
  it("takes the link out of the address, then ends in the app", async () => {
    const before = window.history.length;
    const user = open(`/setup#${LINK}`);
    const password = await screen.findByLabelText(fr.setup.password);
    expect(window.location.href).not.toContain(LINK);
    expect(window.history.length).toBe(before);
    expect(callsTo("/v1/setup/open")).toEqual([{ path: "/v1/setup/open", body: { link: LINK } }]);
    expect(screen.getByRole("heading").textContent).toContain("Awa Ndongo");

    await user.type(password, "short");
    await user.click(button(fr.setup.continue));
    expect(await screen.findByText(fr.setup.tooShort.replace("{min}", "12"))).toBeTruthy();

    await user.clear(password);
    await user.type(password, PASSWORD);
    await user.type(screen.getByLabelText(fr.setup.again), "something else");
    await user.click(button(fr.setup.continue));
    expect(await screen.findByText(fr.setup.mismatch)).toBeTruthy();
    expect(callsTo("/v1/setup/password")).toHaveLength(0);

    await user.clear(screen.getByLabelText(fr.setup.again));
    await user.type(screen.getByLabelText(fr.setup.again), PASSWORD);
    await user.click(button(fr.setup.continue));
    expect(await screen.findByRole("img", { name: fr.setup.qr })).toBeTruthy();
    expect(screen.getByText("ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567")).toBeTruthy();
    expect(callsTo("/v1/setup/password")[0]?.body).toEqual({ link: LINK, password: PASSWORD });
    // For the phone that opened the link itself, which cannot scan its own screen.
    expect(screen.getByRole("link", { name: fr.setup.openApp }).getAttribute("href")).toContain(`secret=${SECRET}`);

    await user.type(await codeStep(), "123456");
    await user.click(button(fr.setup.finish));
    expect(await home()).toBeTruthy();
    expect(callsTo("/v1/setup/code")[0]?.body).toEqual({ link: LINK, code: "123456" });
    const kept = JSON.stringify([{ ...localStorage }, { ...sessionStorage }, window.history.state]);
    for (const value of [LINK, SECRET, PASSWORD]) expect(kept).not.toContain(value);
  });

  it("keeps a wrong code on the scan step", async () => {
    answers["/v1/setup/code"] = refusal(401, "CODE_REFUSED");
    const user = open(`/setup#${LINK}`);
    await user.type(await screen.findByLabelText(fr.setup.password), PASSWORD);
    await user.type(screen.getByLabelText(fr.setup.again), PASSWORD);
    await user.click(button(fr.setup.continue));
    await user.type(await codeStep(), "000000");
    await user.click(button(fr.setup.finish));
    expect((await screen.findByRole("alert")).textContent).toContain(fr.errors.CODE_REFUSED);
    expect(screen.getByRole("img", { name: fr.setup.qr })).toBeTruthy();
  });

  it("shows its own screen for a dead link", async () => {
    answers["/v1/setup/open"] = refusal(410, "SETUP_LINK_INVALID");
    open(`/setup#${LINK}`);
    expect(await screen.findByRole("heading", { name: fr.setup.deadTitle })).toBeTruthy();
    expect(screen.queryByLabelText(fr.setup.password)).toBeNull();
  });

  it("shows the same screen when the link dies between two steps", async () => {
    answers["/v1/setup/password"] = refusal(410, "SETUP_LINK_INVALID");
    const user = open(`/setup#${LINK}`);
    await user.type(await screen.findByLabelText(fr.setup.password), PASSWORD);
    await user.type(screen.getByLabelText(fr.setup.again), PASSWORD);
    await user.click(button(fr.setup.continue));
    expect(await screen.findByRole("heading", { name: fr.setup.deadTitle })).toBeTruthy();
  });

  it("asks for the link again after a refresh", async () => {
    open("/setup");
    expect(await screen.findByRole("heading", { name: fr.setup.missingTitle })).toBeTruthy();
    expect(callsTo("/v1/setup/open")).toHaveLength(0);
  });
});

describe("languages", () => {
  it("have the same keys in French and English", () => {
    const keys = (node: unknown, path = ""): string[] =>
      typeof node === "object" && node !== null
        ? Object.entries(node).flatMap(([key, value]) => keys(value, `${path}.${key}`))
        : [path];
    expect(keys(en).sort()).toEqual(keys(fr).sort());
  });

  it("switch on the page and are remembered", async () => {
    const user = open("/sign-in");
    await passwordStep();
    await user.click(button(fr.language.en));
    expect(await screen.findByRole("heading", { name: en.signIn.title })).toBeTruthy();
    await waitFor(() => expect(document.documentElement.lang).toBe("en"));
    expect(Object.values({ ...localStorage })).toContain("en");
  });

  it("change the messages already under the fields, and only those", async () => {
    const user = open("/sign-in");
    await user.type(await passwordStep(), "awa");
    await user.click(button(fr.signIn.continue));
    expect(await screen.findByText(fr.form.errors.required)).toBeTruthy();
    await user.click(button(fr.language.en));
    expect(await screen.findByText(en.form.errors.required)).toBeTruthy();
    expect(screen.queryByText(fr.form.errors.required)).toBeNull();
  });
});
