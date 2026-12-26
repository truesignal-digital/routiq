import { z } from "zod";

/**
 * The Console's sign-in (ADR-0020): what our own staff's web app and its server
 * say to each other. Nothing here belongs to a company, so none of it goes
 * through the command envelope or a tenant's sign-in contract. Imported as
 * `@routiq/contracts/console`, so the company app never downloads it.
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
