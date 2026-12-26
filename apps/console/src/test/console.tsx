import { focusManager } from "@tanstack/react-query";
import { createBrowserHistory } from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, vi } from "vitest";
import { App } from "../App";
import { createQueryClient } from "../auth/session";
import { i18n } from "../i18n";
import { createAppRouter } from "../router";

export type Answer = { status: number; body?: unknown } | "offline";
type Call = { path: string; body: unknown };

/** The whole app against a server that answers only what a test planned. */
export const answers: Record<string, Answer | ((body: unknown) => Answer | Promise<Answer>)> = {};
const calls: Call[] = [];
let client: ReturnType<typeof createQueryClient> | undefined;

export const callsTo = (path: string) => calls.filter((call) => call.path === path);
export const queryClient = () => client;

export const refusal = (status: number, code: string, retryAfterSeconds?: number): Answer => ({
  status,
  body: { error: { code, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) } },
});
export const NOBODY = refusal(401, "SESSION_REQUIRED");
export const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
export const signedIn = (): Answer => ({
  status: 200,
  body: { operator: { username: "awa", displayName: "Awa Ndongo" }, expiresAt: inMinutes(480) },
});

async function serve(url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const path = String(url);
  const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
  calls.push({ path, body });
  const planned = answers[path];
  const answer = typeof planned === "function" ? await planned(body) : planned;
  if (answer === undefined) throw new Error(`no answer planned for ${path}`);
  if (answer === "offline") throw new TypeError("Failed to fetch");
  return answer.body === undefined
    ? new Response(null, { status: answer.status })
    : Response.json(answer.body, { status: answer.status });
}

export function open(address: string) {
  window.history.replaceState(null, "", address);
  const queries = createQueryClient();
  client = queries;
  render(<App client={queries} router={createAppRouter(createBrowserHistory())} />);
  return userEvent.setup();
}

export const button = (name: string) => screen.getByRole("button", { name });

/** Nobody is signed in and no company exists until a test says so. */
export function fakeServer() {
  beforeEach(async () => {
    calls.length = 0;
    for (const path of Object.keys(answers)) delete answers[path];
    answers["/v1/session"] = NOBODY;
    answers["/v1/workspaces"] = { status: 200, body: { items: [], nextCursor: null } };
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
}
