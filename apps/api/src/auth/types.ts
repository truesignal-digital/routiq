import type { BranchScope, PrincipalType, Role } from "@routiq/contracts";

/** What verifying a bearer token yields — nothing provider-specific may leak past this. */
export interface VerifiedIdentity {
  principalId: string;
  workspaceId: string;
  /** The session the token opened, where the provider keeps one (local sessions do). */
  sessionId?: string;
}

/**
 * Narrow identity-verification seam (ARCHITECTURE.md §6a guard 1).
 * Local sessions implement it today (username/PIN, tests, on-prem);
 * Supabase Auth becomes another implementation behind the same interface.
 */
export interface IdentityProvider {
  verifyToken(token: string): Promise<VerifiedIdentity | null>;
}

/** Server-derived actor context. Never constructed from client-supplied tenant/actor fields. */
export interface AuthContext {
  workspaceId: string;
  principalId: string;
  principalType: PrincipalType;
  membershipId: string;
  role: Role;
  branchScope: BranchScope;
  /**
   * The session this request arrived on, so a command that ends a member's
   * sessions can keep the one they are using (`change-my-pin`). Absent for a
   * caller with no local session.
   */
  sessionId?: string;
  /**
   * Present when the member's PIN was set by someone else and must be replaced
   * before anything but `/v1/me` and `change-my-pin` (`requireAuth`).
   */
  pinChangeRequired?: true;
}

/**
 * The vendor operator running a platform-scope command. A separate type rather
 * than an AuthContext with nullable workspace fields: tenant handlers keep a
 * context whose workspaceId, membership and role always exist, so none of them
 * has to be defensive about an actor that provisioning invented.
 */
export interface OperatorContext {
  kind: "platform";
  principalId: string;
  principalType: "VENDOR_OPERATOR";
  displayName: string;
}

export type CommandActorContext = AuthContext | OperatorContext;

export function isOperatorContext(ctx: CommandActorContext): ctx is OperatorContext {
  return "kind" in ctx && ctx.kind === "platform";
}
