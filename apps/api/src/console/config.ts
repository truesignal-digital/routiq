import { MIN_KEY_LENGTH, PAYLOAD_HMAC_KEY_ENV } from "../commands/payload-fingerprint.js";

export interface ConsoleConfig {
  /** The one origin the web app is served from. Writes from any other are refused. */
  origin: string;
  databaseUrl: string;
  /** Encrypts the authenticator secrets. */
  secretKey: Buffer;
  port: number;
}

/** Each of these opens a company's data, so a Console that can see one is wired wrongly (ADR-0020). */
const NEVER_HERE = ["DATABASE_URL", "AUTH_DATABASE_URL", "MIGRATION_DATABASE_URL", "POSTGRES_PASSWORD"] as const;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is missing. See ops/prod/console.env.example.`);
  return value;
}

function originOf(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  const secure = url?.protocol === "https:" || (url?.protocol === "http:" && LOCAL_HOSTS.has(url.hostname));
  if (!url || !secure || url.pathname !== "/" || url.search || url.hash || url.username) {
    throw new Error("CONSOLE_URL must be https://<hostname> and nothing after it (http only on localhost).");
  }
  return url.origin;
}

/** Messages name the variable and never its value: they end up in the container log. */
export function readConsoleConfig(env: NodeJS.ProcessEnv): ConsoleConfig {
  const found = NEVER_HERE.filter((name) => env[name] !== undefined);
  if (found.length > 0) {
    throw new Error(`The Console refuses to start: ${found.join(", ")} must not be in its environment (ADR-0020).`);
  }

  const secretKey = required(env, "CONSOLE_SECRET_KEY");
  if (!/^[0-9a-f]{64}$/i.test(secretKey)) {
    throw new Error("CONSOLE_SECRET_KEY must be 64 hexadecimal characters.");
  }
  // Used by the command pipeline, which reads it itself: checked here so that a
  // missing key stops the boot and not the first switch.
  if (required(env, PAYLOAD_HMAC_KEY_ENV).length < MIN_KEY_LENGTH) {
    throw new Error(`${PAYLOAD_HMAC_KEY_ENV} must be at least ${MIN_KEY_LENGTH} characters.`);
  }
  const port = Number(env["PORT"] ?? 3002);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT must be a port number.");

  return {
    origin: originOf(required(env, "CONSOLE_URL")),
    databaseUrl: required(env, "CONSOLE_DATABASE_URL"),
    secretKey: Buffer.from(secretKey, "hex"),
    port,
  };
}
