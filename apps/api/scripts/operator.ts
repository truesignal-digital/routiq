/**
 * Our own staff's Console accounts (ADR-0020). Runs on our server, over the
 * owner's connection:
 *
 *   pnpm --filter @routiq/api operator create --username awa.7k --name "Awa Ndongo"
 *   pnpm --filter @routiq/api operator reset --username awa.7k
 *   pnpm --filter @routiq/api operator disable --username awa.7k
 *
 * `create` and `reset` print a link that works once, for one hour, at
 * CONSOLE_URL. The person opens it to choose their password and scan their code.
 */
import "dotenv/config";
import { parseArgs } from "node:util";
import {
  createOperatorAccount,
  disableOperatorAccount,
  resetOperatorAccount,
  type SetupLink,
} from "../src/auth/operators.js";
import { authDb, authPool, pool } from "../src/db/client.js";

const USAGE =
  "Usage: pnpm --filter @routiq/api operator (create --username <username> --name <name> | " +
  "reset --username <username> | disable --username <username>)";

function consoleOrigin(): string {
  const value = process.env["CONSOLE_URL"];
  if (!value || !URL.canParse(value)) {
    throw new Error("CONSOLE_URL is missing: without the Console's address there is no link to give.");
  }
  return new URL(value).origin;
}

function printLink(origin: string, setup: SetupLink): void {
  console.log(`${origin}/setup#${setup.link}`);
  console.log(`For ${setup.username} only. It works once, until ${setup.expiresAt.toISOString()}.`);
}

try {
  const { values, positionals } = parseArgs({
    options: { username: { type: "string" }, name: { type: "string" } },
    strict: true,
    allowPositionals: true,
  });
  const [action] = positionals;
  const { username, name } = values;
  if (positionals.length !== 1 || !username) throw new Error(USAGE);

  if (action === "create" && name !== undefined) {
    const origin = consoleOrigin();
    printLink(origin, await createOperatorAccount(authDb, { username, displayName: name }));
  } else if (action === "reset" && name === undefined) {
    const origin = consoleOrigin();
    printLink(origin, await resetOperatorAccount(authDb, username));
    console.log("The old password, authenticator and sessions no longer work.");
  } else if (action === "disable" && name === undefined) {
    await disableOperatorAccount(authDb, username);
    console.log(`${username} can no longer sign in, and every open session has ended.`);
  } else {
    throw new Error(USAGE);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await Promise.all([pool.end(), authPool.end()]);
}
