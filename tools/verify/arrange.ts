import { randomUUID } from "node:crypto";
import { resolveAccount } from "./accounts.js";
import type { SlotState } from "./stack.js";

export interface CommandResult {
  status: number;
  body: unknown;
}

async function tokenFor(state: SlotState, role: string): Promise<string> {
  const account = resolveAccount(role);
  const login = await fetch(`${state.urls.api}/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workspaceSlug: account.workspace, username: account.username, pin: account.pin }),
  });
  const session = (await login.json()) as { token?: string };
  if (login.status !== 200 || session.token === undefined) throw new Error(`login as ${account.username} failed with ${login.status}`);
  return session.token;
}

/**
 * Sets a flow's preconditions through the real command pipeline as another
 * seeded account (a director's threshold, a finance lock), so a flow can play
 * one role in the browser while the arrangement comes from the role that owns it.
 */
export async function commandAs(
  state: SlotState,
  role: string,
  name: string,
  payload: Record<string, unknown>,
  expectedVersion?: number,
): Promise<CommandResult> {
  const token = await tokenFor(state, role);
  const res = await fetch(`${state.urls.api}/v1/commands/${name}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      version: 1,
      envelope: {
        commandId: randomUUID(),
        idempotencyKey: `verify-${randomUUID()}`,
        origin: "HUMAN_UI",
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      },
      payload,
    }),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON; keep the text
  }
  return { status: res.status, body };
}

/** `commandAs`, failing the flow unless the command commits. */
export async function mustCommand(
  state: SlotState,
  role: string,
  name: string,
  payload: Record<string, unknown>,
  expectedVersion?: number,
): Promise<Record<string, unknown>> {
  const result = await commandAs(state, role, name, payload, expectedVersion);
  if (result.status !== 200) throw new Error(`${name} as ${role} → ${result.status} ${JSON.stringify(result.body)}`);
  return result.body as Record<string, unknown>;
}

/** Reads the slot API as a seeded account. */
export async function readAs(state: SlotState, role: string, route: string): Promise<CommandResult> {
  const token = await tokenFor(state, role);
  const res = await fetch(`${state.urls.api}${route}`, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** Whole francs from a money label such as "−85 000 FCFA" or "1 650 000". */
export function francs(text: string): number {
  const digits = text.replace(/[^\d]/g, "");
  if (digits === "") throw new Error(`no amount in "${text}"`);
  const value = Number(digits);
  return /[−-]\s*\d/.test(text) ? -value : value;
}
