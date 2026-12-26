import { z } from "zod";
import { companyLogo } from "../company-logo.js";
import { companyTheme } from "../company-theme.js";
import { MODULE_CODES } from "../modules.js";
import { PRINCIPAL_TYPES, ROLES } from "../roles.js";
import { TEMPLATE_CODES } from "../templates.js";

/**
 * `/v1/me`: who is signed in and what their workspace switched on. The auth
 * context is server-derived; the two names are there so the shell can say who
 * you are ("Sali Ahmadou", "Transports Ngwa") instead of a login and a slug.
 */
export const meResponse = z.object({
  workspaceId: z.uuid(),
  principalId: z.uuid(),
  principalType: z.enum(PRINCIPAL_TYPES),
  membershipId: z.uuid(),
  role: z.enum(ROLES),
  branchScope: z.union([z.literal("ALL"), z.array(z.uuid())]),
  /** The member's own name, as the people list shows it. */
  displayName: z.string().min(1),
  /** The company's name, not its sign-in slug. */
  workspaceName: z.string().min(1),
  /** Absent while the company has no logo; `GET /v1/company-logo/:artifactId` serves the picture. */
  companyLogo: companyLogo.optional(),
  /** Absent while nobody has chosen: the app looks like ROUTIQ and proposes the themes. */
  companyTheme: companyTheme.optional(),
  /**
   * The workspace's time zone. "Today" and "this month" are the workspace's,
   * not the device's: a phone set to another zone, or past midnight, must not
   * move them (#639).
   */
  timezone: z.string().min(1),
  enabledModules: z.array(z.enum(MODULE_CODES)),
  /**
   * Workspaces provisioned before `provision-workspace` existed are
   * grandfathered to every preset, so this is never empty.
   */
  enabledPresets: z.array(z.enum(TEMPLATE_CODES)).min(1),
  /**
   * Present (true) while the member must replace a PIN someone else set; the
   * app shows Choose your PIN instead of the shell until then.
   */
  pinChangeRequired: z.literal(true).optional(),
  /**
   * Present (true) while the company has one branch, so nothing can move
   * between two and Stock hides Transfer orders. A closed branch still counts:
   * its past transfers stay reachable.
   */
  oneBranch: z.literal(true).optional(),
});

export type MeResponse = z.infer<typeof meResponse>;
