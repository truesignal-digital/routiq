import { z } from "zod";
import { moduleToggleV2Payload } from "./commands/module-toggle.js";
import { commandEnvelope } from "./envelope.js";
import { TOGGLEABLE_MODULE_CODES } from "./modules.js";
import { TEMPLATE_CODES } from "./templates.js";

/**
 * The Console (ADR-0020): what our own staff's web app and its server say to
 * each other. Imported as `@routiq/contracts/console`, so the company app never
 * downloads it.
 */

/**
 * Signing in. Nothing here belongs to a company, so none of it goes through the
 * command envelope or a tenant's sign-in contract.
 */
export const OPERATOR_PASSWORD_MIN = 12;
export const OPERATOR_PASSWORD_MAX = 200;

/** Typed on a phone, so capitals and stray spaces are forgiven. */
const typedUsername = z.string().trim().toLowerCase();

export const operatorUsername = typedUsername.regex(/^[a-z][a-z0-9.-]{1,30}$/);

/** Six digits, with the space many authenticator apps show in the middle. */
export const authenticatorCode = z
  .string()
  .transform((typed) => typed.replace(/\s/g, ""))
  .pipe(z.string().regex(/^\d{6}$/));

const opaqueToken = z.string().min(1).max(200);

/**
 * A username that breaks the rule for new accounts is still answered like any
 * unknown one, so only its length is checked here.
 */
export const operatorPasswordRequest = z.object({
  username: typedUsername.pipe(z.string().min(1).max(80)),
  password: z.string().min(1).max(OPERATOR_PASSWORD_MAX),
});
export type OperatorPasswordRequest = z.input<typeof operatorPasswordRequest>;

/** The right password opens nothing: it earns five minutes to type the code. */
export const operatorPasswordResponse = z.object({
  step: opaqueToken,
  expiresAt: z.iso.datetime({ offset: true }),
});
export type OperatorPasswordResponse = z.infer<typeof operatorPasswordResponse>;

export const operatorCodeRequest = z.object({ step: opaqueToken, code: authenticatorCode });
export type OperatorCodeRequest = z.input<typeof operatorCodeRequest>;

export const consoleSession = z.object({
  operator: z.object({ username: z.string(), displayName: z.string() }),
  expiresAt: z.iso.datetime({ offset: true }),
});
export type ConsoleSession = z.infer<typeof consoleSession>;

export const operatorSetupRequest = z.object({ link: opaqueToken });
export type OperatorSetupRequest = z.input<typeof operatorSetupRequest>;

export const operatorSetupResponse = z.object({
  username: z.string(),
  displayName: z.string(),
  expiresAt: z.iso.datetime({ offset: true }),
});
export type OperatorSetupResponse = z.infer<typeof operatorSetupResponse>;

export const operatorSetupPasswordRequest = z.object({
  link: opaqueToken,
  password: z.string().min(OPERATOR_PASSWORD_MIN).max(OPERATOR_PASSWORD_MAX),
});
export type OperatorSetupPasswordRequest = z.input<typeof operatorSetupPasswordRequest>;

/** `secret` is what the person types when their phone cannot scan the code made from `otpauthUri`. */
export const operatorSetupPasswordResponse = z.object({
  secret: z.string(),
  otpauthUri: z.string().startsWith("otpauth://totp/"),
});
export type OperatorSetupPasswordResponse = z.infer<typeof operatorSetupPasswordResponse>;

export const operatorSetupCodeRequest = z.object({ link: opaqueToken, code: authenticatorCode });
export type OperatorSetupCodeRequest = z.input<typeof operatorSetupCodeRequest>;

const moduleCode = z.enum(TOGGLEABLE_MODULE_CODES);

/** Why the switch this module would get next is refused now, and the modules that hold it. */
export const consoleModuleLock = z.strictObject({
  code: z.enum(["MODULE_ALWAYS_ON", "MODULE_STILL_REQUIRED", "MODULE_DEPENDENCY_DISABLED"]),
  modules: z.array(moduleCode),
});
export type ConsoleModuleLock = z.infer<typeof consoleModuleLock>;

/**
 * Everything the Console may read about a company, field by field (the table in
 * ADR-0020). A field that is not here never leaves the server: adding one starts
 * with that table.
 */
export const consoleWorkspace = z.object({
  slug: z.string(),
  name: z.string(),
  createdAt: z.iso.datetime(),
  presets: z.array(z.enum(TEMPLATE_CODES)),
  modules: z.array(
    z.object({ code: moduleCode, enabled: z.boolean(), lock: consoleModuleLock.nullable() }),
  ),
  branches: z.array(z.object({ code: z.string(), name: z.string(), active: z.boolean() })),
});
export type ConsoleWorkspace = z.infer<typeof consoleWorkspace>;

const cursor = z.string().min(1).max(500);
export const consolePageQuery = z.strictObject({ cursor: cursor.optional() });

export const consoleWorkspaceList = z.object({
  items: z.array(consoleWorkspace),
  nextCursor: cursor.nullable(),
});
export type ConsoleWorkspaceList = z.infer<typeof consoleWorkspaceList>;

/** One change we made to a company's setup. */
export const consoleChange = z.object({
  commandId: z.uuid(),
  occurredAt: z.iso.datetime(),
  /** Which of us. Null when it was made on the command line, which signs for no one. */
  by: z.string().nullable(),
  change: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("module"), code: moduleCode, enabled: z.boolean() }),
    z.object({ kind: z.literal("preset"), code: z.enum(TEMPLATE_CODES), enabled: z.boolean() }),
  ]),
  /** Null when none was asked for: a preset change, or a module change before v3. */
  reason: z.string().nullable(),
});
export type ConsoleChange = z.infer<typeof consoleChange>;

export const consoleChangeList = z.object({
  items: z.array(consoleChange),
  nextCursor: cursor.nullable(),
});
export type ConsoleChangeList = z.infer<typeof consoleChangeList>;

export const CONSOLE_REASON_MAX = 200;

/**
 * v3 of `enable-module` and `disable-module`: v2 with the reason of the change,
 * kept in the company's own history (ADR-0020). The Console and the command
 * line send nothing else.
 */
export const moduleToggleV3Payload = moduleToggleV2Payload.extend({
  reason: z.string().trim().min(1).max(CONSOLE_REASON_MAX),
});
export type ModuleToggleV3Payload = z.infer<typeof moduleToggleV3Payload>;

/** The one thing a person types for a switch. */
export const consoleReason = moduleToggleV3Payload.pick({ reason: true });

/** The only two writes the Console has besides signing in, and only with a reason. The name is in the address. */
export const consoleCommandName = z.enum(["enable-module", "disable-module"]);
export type ConsoleCommandName = z.infer<typeof consoleCommandName>;

export const consoleCommand = z.strictObject({
  version: z.literal(3),
  envelope: z.strictObject({
    commandId: commandEnvelope.shape.commandId,
    idempotencyKey: commandEnvelope.shape.idempotencyKey,
    origin: z.literal("HUMAN_UI"),
  }),
  payload: moduleToggleV3Payload,
});
export type ConsoleCommand = z.infer<typeof consoleCommand>;

/** On a retry this names the first command that carried the key, which is the one in the list of changes. */
export const consoleCommandResult = z.object({ commandId: z.uuid() });
export type ConsoleCommandResult = z.infer<typeof consoleCommandResult>;

export const CONSOLE_ERROR_CODES = [
  "VALIDATION_FAILED",
  /** Wrong password, unknown username, locked or closed account: one answer for all. */
  "SIGN_IN_REFUSED",
  /** Wrong, or right but already used. */
  "CODE_REFUSED",
  /** Five minutes passed, or the step was already used: start again with the password. */
  "STEP_EXPIRED",
  "ACCOUNT_LOCKED",
  "ACCOUNT_CLOSED",
  "SETUP_LINK_INVALID",
  "SESSION_REQUIRED",
  "ORIGIN_REFUSED",
  "NOT_FOUND",
  "WORKSPACE_NOT_FOUND",
  "MODULE_ALWAYS_ON",
  "MODULE_STILL_REQUIRED",
  "MODULE_DEPENDENCY_DISABLED",
  "IDEMPOTENCY_KEY_REUSED",
  "INTERNAL",
] as const;
export type ConsoleErrorCode = (typeof CONSOLE_ERROR_CODES)[number];

export const consoleErrorBody = z.object({
  error: z.object({
    code: z.enum(CONSOLE_ERROR_CODES),
    /** On ACCOUNT_LOCKED only. */
    retryAfterSeconds: z.number().int().positive().optional(),
  }),
});
export type ConsoleErrorBody = z.infer<typeof consoleErrorBody>;
