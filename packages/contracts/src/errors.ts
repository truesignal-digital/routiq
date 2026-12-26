/**
 * Stable machine-readable API error codes. Clients localize (fr-CM default);
 * the API never sends human-language sentences.
 */
export const AUTH_ERROR_CODES = [
  "AUTH_REQUIRED",
  "AUTH_INVALID_TOKEN",
  "AUTH_INVALID_CREDENTIALS",
  "AUTH_LOCKED",
  /** 403: the member must replace a PIN someone else set before anything else (`change-my-pin`). */
  "PIN_CHANGE_REQUIRED",
] as const;

export type AuthErrorCode = (typeof AUTH_ERROR_CODES)[number];

export const VALIDATION_ERROR_CODES = ["VALIDATION_FAILED"] as const;

export type ValidationErrorCode = (typeof VALIDATION_ERROR_CODES)[number];

/** A sender past its per-minute telemetry allowance (`POST /v1/telemetry`, ADR-0011). */
export const TELEMETRY_ERROR_CODES = ["RATE_LIMITED"] as const;

export type TelemetryErrorCode = (typeof TELEMETRY_ERROR_CODES)[number];

/**
 * A read that refuses on its own terms. `EXPORT_TOO_LARGE`: an export above
 * its row limit (#429); `metadata` carries `limit` and `count`.
 */
export const READ_ERROR_CODES = ["EXPORT_TOO_LARGE"] as const;

export type ReadErrorCode = (typeof READ_ERROR_CODES)[number];

export const COMMAND_ERROR_CODES = [
  "COMMAND_NOT_FOUND",
  "ROLE_FORBIDDEN",
  "MODULE_DISABLED",
  "APPROVAL_REQUIRED",
  "IDEMPOTENCY_KEY_REUSED",
  "REFERENCE_NOT_FOUND",
  "DUPLICATE_ASSET_CODE",
  "DUPLICATE_BRANCH_CODE",
  /**
   * A branch name already in use in this workspace (`branches_ws_name_uq`). The
   * name identifies the branch across the shell — switcher, scope line, toast —
   * so it has to be as unique as the code.
   */
  "DUPLICATE_BRANCH_NAME",
  /**
   * A plate another vehicle in this workspace already carries, compared without
   * spaces or case (`LT 482 AB` = `lt482ab`). Checked by `update-asset-details`.
   */
  "DUPLICATE_REGISTRATION_NUMBER",
  "UNIQUE_CONSTRAINT_VIOLATION",
  "COMMAND_FAILED",
  /**
   * A command whose handler returned success without writing an audit event
   * for itself (#153). The dispatcher rolls the whole command back; nothing it
   * wrote is kept. A server bug, never the caller's.
   */
  "AUDIT_EVENT_MISSING",
  "EXPECTED_VERSION_REQUIRED",
  "VERSION_CONFLICT",
  "INVALID_STATE_TRANSITION",
  "TEMPLATE_FIELD_INVALID",
  "ARTIFACT_UPLOAD_INCOMPLETE",
  "ARTIFACT_INTEGRITY_MISMATCH",
  "UNSUPPORTED_MEDIA_TYPE",
  "COMPANY_LOGO_TOO_LARGE",
  "STORAGE_FAILED",
  "ASSET_NOT_OPERATIONAL",
  "DOCUMENT_ALREADY_SUPERSEDED",
  /** Correcting or ending a warranty that a newer version replaced, or that was already ended (#767). */
  "WARRANTY_NOT_CURRENT",
  "POSTINGS_SUM_MISMATCH",
  "MAKER_CANNOT_APPROVE",
  /**
   * `update-approval-threshold` v2 with a recording threshold at or above the
   * Finance ceiling (#354): Finance would have no band left to decide.
   */
  "RECORDING_THRESHOLD_NOT_BELOW_CEILING",
  /**
   * Editing a pending entry someone else recorded (#85). Only its author may
   * change it while it waits; anyone else with the right role rejects it.
   */
  "NOT_ENTRY_AUTHOR",
  /**
   * A role the roles reference limits to its own records acting on someone
   * else's: a DRIVER closing or swapping the vehicle on a trip another person
   * recorded, a DRIVER or TECHNICIAN attaching a file to another person's entry.
   */
  "OWN_RECORDS_ONLY",
  "ENTRY_ALREADY_REVERSED",
  /**
   * Reversing an entry that is itself a reversal (#130). Reversal is one level
   * only; a mistaken reversal is undone by recording the entry again.
   */
  "ENTRY_IS_REVERSAL",
  /**
   * Cancelling an expense that has been paid back or paid for, in whole or in
   * part (ADR-0019): the payments would exceed what is left owed. Cancel them
   * first. `metadata` carries `paidMinor` and `owedAfterMinor`.
   */
  "ENTRY_HAS_PAYMENTS",
  /** Paying, or cancelling a payment, to or from oneself, at every role (ADR-0019). */
  "PAYMENT_TO_SELF",
  /** More than is owed right now; `metadata.owedMinor` says how much is left. */
  "PAYMENT_OVER_OWED",
  /** Giving where there is money to take back, or the other way round. */
  "PAYMENT_WRONG_DIRECTION",
  /** A cashier paying by bank or "other": the cash desk pays in cash, MoMo or Orange Money. */
  "PAYMENT_METHOD_NOT_ALLOWED",
  /** The payment is cancelled already, or is itself a cancellation. */
  "PAYMENT_ALREADY_CANCELLED",
  "PERIOD_LOCKED",
  "CATEGORY_KIND_MISMATCH",
  "ACTIVITY_CLOSE_BLOCKED",
  "COMMAND_SCOPE_FORBIDDEN",
  "DUPLICATE_WORKSPACE_SLUG",
  "PRESET_DISABLED",
  "DUPLICATE_CATEGORY_CODE",
  /**
   * `register-supplier` or `update-supplier` naming a supplier the way another
   * active party of the workspace is already named, compared trimmed, without
   * case and with single spaces (ADR-0016). `metadata.partyId` is the one that
   * holds the name. Duplicates are refused, never merged.
   */
  "PARTY_NAME_TAKEN",
  /** `update-person` or `register-person` with a staff number another person already has (`persons_ws_code_uq`). */
  "PERSON_CODE_TAKEN",
  "CATEGORY_LAYER_INVALID",
  "CATEGORY_ALREADY_INACTIVE",
  "CATEGORY_ALREADY_ACTIVE",
  "PRESET_ALREADY_SET",
  "LAST_PRESET",
  /**
   * A part whose name another part of this workspace already has, compared
   * trimmed and without case or accents (`inventory_items_ws_name_key_uq`):
   * "Filtre à huile" = " filtre a HUILE ".
   */
  "INVENTORY_ITEM_NAME_TAKEN",
  /**
   * `reverse-stock-receipt` on a receipt already taken back (#757). A receipt
   * is reversed at most once (`stock_movements_reverses_uq`).
   */
  "STOCK_RECEIPT_ALREADY_REVERSED",
  /**
   * `reverse-stock-receipt` while the receipt's invoice still waits in Money's
   * approval queue: approve or reject the invoice first, then take the
   * receipt back.
   */
  "STOCK_RECEIPT_EXPENSE_PENDING",
  /**
   * The store's arithmetic refused the movement (`packages/domain`
   * stock-valuation's RangeError): a quantity or a value it cannot take.
   */
  "STOCK_VALUATION_REFUSED",
  /**
   * `return-stock` for more than the issue still has out: what was issued less
   * what already came back (#758). `metadata.remainingQuantity` says how many
   * may still come back.
   */
  "STOCK_RETURN_EXCEEDS_ISSUE",
  /**
   * `count-stock` with no reason while the count differs from the system
   * (#759): only the server knows the system quantity at the time of the
   * count, so it is the one that asks. `metadata.systemQuantity` says what the
   * store held.
   */
  "STOCK_COUNT_REASON_REQUIRED",
  /**
   * Direction approving or rejecting a count that an Administrateur did not
   * make (docs/specs/stock.md, Proposed 3): an Administrateur decides counts;
   * Direction decides only an Administrateur's own, so that no Administrateur
   * waits on themselves.
   */
  "STOCK_COUNT_ADMIN_DECIDES",
  /**
   * Owner decision (#843, 2026-12-17): `approve-stock-count` on a
   * count whose store balance moved since it was made, or that kept no
   * balance version (made before migration 0060). Nothing is written and the
   * count stays SUBMITTED: reject it and count again. `metadata` carries
   * `systemQuantity`, `onHandQuantity` and `versionRecorded`.
   *
   * Also `count-stock` v2, when the store no longer holds the quantity its form
   * showed: `systemQuantity` is what the form showed, `onHandQuantity` what the
   * store holds now. No count exists yet, so there is nothing to reject.
   */
  "STOCK_COUNT_STALE",
  /**
   * A Technician cancelling a purchase order somebody else asked for: the
   * person who asked, an Administrator or the Director cancels it.
   */
  "PURCHASE_ORDER_NOT_REQUESTER",
  /**
   * `self-approve-purchase-order` on a revision another person submitted: it
   * has a second person, so it goes through `approve-purchase-order`.
   */
  "PURCHASE_ORDER_NOT_SUBMITTER",
  /**
   * A corrected purchase order naming another branch than the order's: the
   * store it is delivered to does not change. `metadata.branchCode` says which.
   */
  "PURCHASE_ORDER_BRANCH_FIXED",
  /** Cancelling a purchase order whose goods are already in the store. */
  "PURCHASE_ORDER_ALREADY_RECEIVED",
  /**
   * `reverse-stock-receipt` on goods received against a purchase order: the
   * order counts them, and their entry in Money is the whole delivery's.
   * `metadata.orderId` names the order.
   */
  "STOCK_RECEIPT_FROM_ORDER",
  /** Cancelling a transfer: only whoever asked for it, or a manager of the source branch. */
  "TRANSFER_NOT_REQUESTER",
  /** Settling a transfer's missing units takes somebody who neither dispatched nor confirmed it. */
  "TRANSFER_SETTLER_TOOK_PART",
  /** More units to settle than the line still has in transit. `metadata.inTransit` says how many. */
  "TRANSFER_SETTLEMENT_OVER_TRANSIT",
  /**
   * Asking for, or approving, more than the source store can give: what it
   * holds, less what other open transfers already hold there.
   * `metadata.itemId`, `requested` and `available` say which item and by how much.
   */
  "TRANSFER_OVER_AVAILABLE",
  /**
   * Dispatching more of an item than was approved, or than the books say the
   * source store holds. `metadata.itemId`, `loaded`, `approved` and `onHand`
   * say which; the storekeeper sends less, or has the store counted.
   */
  "TRANSFER_DISPATCH_OVER_LIMIT",
  /** A username already exists in this workspace (`credentials_ws_username_uq`). */
  "USERNAME_TAKEN",
  /** Demoting or deactivating the workspace's only remaining active DIRECTOR. */
  "LAST_DIRECTOR",
  /** An admin deactivating their own membership — the lockout foot-gun. */
  "SELF_DEACTIVATION",
  /** A member changing their own role or branches (ADR-0009: nobody changes their own role). */
  "SELF_ROLE_CHANGE",
  /**
   * A member command on a role the actor may not manage: an ADMIN gives,
   * changes or removes only DRIVER, TECHNICIAN and CASHIER, and no tenant
   * command gives, changes or removes DIRECTOR. Checked on both the member's
   * current role and the new one.
   */
  "MEMBER_ROLE_NOT_GRANTABLE",
  /** An ADMIN reaching a member, or a branch scope, outside their own branches. */
  "MEMBER_BRANCH_OUT_OF_SCOPE",
  /**
   * `link-person-login` naming a login another person already holds. One
   * login belongs to one person (ADR-0010); unlink it from them first.
   */
  "LOGIN_ALREADY_LINKED",
  /**
   * `change-my-pin` with a current PIN that does not open the caller's login.
   * Counts toward PIN_CHANGE_LOCKED.
   */
  "CURRENT_PIN_INCORRECT",
  /**
   * `change-my-pin` while the login is locked. Wrong PINs typed at sign-in and
   * wrong current PINs here count on one counter; the fifth locks both doors for
   * fifteen minutes. `metadata.retryAfterSeconds` says how long.
   */
  "PIN_CHANGE_LOCKED",
  /** DIRECTOR always covers every branch, so its branch scope can only be ALL. */
  "DIRECTOR_REQUIRES_ALL_BRANCHES",
  /** Deactivating the workspace's only remaining active branch. */
  "LAST_BRANCH",
  /** A new record targeting a branch that has been deactivated. */
  "BRANCH_INACTIVE",
  /** A branch status flip that would change nothing — the caller's list is stale. */
  "BRANCH_STATUS_ALREADY_SET",
  /**
   * A work order naming an operational issue reported against a different
   * asset. Both rows are in the workspace, so the composite tenant FK is
   * satisfied and only the command layer can catch it.
   */
  "ISSUE_ASSET_MISMATCH",
  /**
   * A work order that belongs to a different asset than the record naming it:
   * a release citing another truck's repair, or a cost posting whose assetId
   * and workOrderId point at two different vehicles.
   */
  "WORK_ORDER_ASSET_MISMATCH",
  /**
   * Releasing an asset with no COMPLETED work order answering the signalement
   * that grounded it. Completion is what says the repair is finished and, above
   * the band, that its cost was accepted; without it the release would put an
   * unrepaired truck back on the road. `metadata.overrideAllowed` says whether
   * the grounding signalement is already closed, which is the one case an
   * explicit override reason can stand in for the work order.
   */
  "WORK_ORDER_NOT_COMPLETED",
  /**
   * A release citing a completed work order that does not answer the
   * signalement behind the current grounding — an older repair, or preventive
   * work, cannot vouch for a fault it was never about.
   */
  "WORK_ORDER_ISSUE_MISMATCH",
  /**
   * A cost attributed to a work order that takes none (#28): pending work has
   * not been authorized, a completion awaiting sign-off is being judged on the
   * cost it declared, and rejected or cancelled work is closed to new spend. A
   * COMPLETED order takes the late invoice (#82). Reversals are exempt — they
   * correct what already stands.
   */
  "WORK_ORDER_NOT_OPEN",
  /**
   * A cost on a work order that is already completed, with no description
   * saying why it comes after the close (#82). The description is the reason.
   */
  "LATE_COST_REASON_REQUIRED",
  /**
   * A revenue line naming a work order (#432). A work order collects what a
   * repair cost; money coming in is never one of its lines, whoever records it.
   */
  "WORK_ORDER_COST_ONLY",
  /**
   * A close that says its cost is in the books (`costOutcome: LINES`) when the
   * order has no cost recorded and the close carries none (#81). Closing is
   * where money is declared; "no cost" is its own explicit choice.
   */
  "WORK_ORDER_COST_MISSING",
  /**
   * A close declaring the repair cost nothing (`costOutcome: NO_COST`) while the
   * order already carries recorded cost — someone added a line since the form
   * was opened. The closer reopens the form and sees it.
   */
  "WORK_ORDER_HAS_COSTS",
  /**
   * A command reserved for a human principal — release to service (§5.1:
   * "never AI") — called by an AI agent or an integration.
   */
  "HUMAN_PRINCIPAL_REQUIRED",
  /**
   * Releasing an asset that holds no open availability interval — it was never
   * taken out of service, or someone released it first.
   */
  "ASSET_NOT_UNAVAILABLE",
  /**
   * The member who declared the work complete — or who closed the grounding
   * signalement themselves — trying to release the asset, after a
   * safety-critical report. Two pairs of eyes before a truck flagged unsafe
   * carries passengers again.
   */
  "SELF_RELEASE_FORBIDDEN",
  /**
   * Releasing a vehicle while a safety-critical signalement OTHER than the one
   * that grounded it is still OPEN. A second safety-critical report on a truck
   * already down opens no interval of its own, so the release is the last point
   * where it can hold the truck back. `metadata.openIssueIds` lists them; each
   * has to be resolved or dismissed first. Applies to the override path too.
   */
  "SAFETY_ISSUE_OPEN",
  /**
   * A custodian who cannot hold the vehicle: `metadata.reason` is DEACTIVATED
   * (the membership was revoked) or OUT_OF_SCOPE (their branches do not cover
   * the vehicle's branch after the move).
   */
  "CUSTODIAN_INELIGIBLE",
  /**
   * A severity change that would change nothing (#96): marking safety-critical
   * a problem already marked so, or taking the mark off one that has none. The
   * caller's screen is stale.
   */
  "ISSUE_SEVERITY_ALREADY_SET",
  /**
   * "I'm on it" on a problem somebody is already on (#885): the tap came
   * second. `metadata.takenBy` names them, `metadata.takenByYou` says it is
   * the caller.
   */
  "ISSUE_ALREADY_TAKEN",
  /** Letting go of a problem somebody else is on, or nobody is (#885). */
  "ISSUE_NOT_YOURS",
  /**
   * "It isn't fixed" on a repair somebody already sent back, with no new
   * completion since (#885): the workshop has it.
   */
  "REPAIR_ALREADY_SENT_BACK",
  /**
   * Acknowledging a note that is not Direction's (#98). Only Direction's notes
   * wait in the To-do for someone to say they saw them.
   */
  "NOTE_NOT_FROM_DIRECTION",
  /**
   * Direction acknowledging its own note (#98). The note waits for the team;
   * its author saying "seen" would take it out of the To-do unread.
   */
  "NOTE_AUTHOR_CANNOT_ACKNOWLEDGE",
  /**
   * A planned trip naming a driver who cannot drive it (ADR-0012 §3):
   * `metadata.reason` is INACTIVE (the person is no longer active) or
   * NOT_A_DRIVER (their usual job is not Chauffeur).
   */
  "DRIVER_INELIGIBLE",
  /**
   * Turning off, or creating a company without, a module every company keeps
   * (the module manifests' `alwaysOn`): Vehicles. `metadata.module` names it.
   */
  "MODULE_ALWAYS_ON",
  /**
   * Turning a module off while a module that requires it is on (the module
   * manifests' `requires`): Trips while Scheduling is on. `metadata.requiredBy`
   * names them; turn those off first.
   */
  "MODULE_STILL_REQUIRED",
  /**
   * Turning a module on while a module it requires is off: Scheduling while
   * Trips is off. `metadata.requires` names them; turn those on first.
   */
  "MODULE_DEPENDENCY_DISABLED",
  /** An uploaded spreadsheet the server cannot read: the old `.xls` format. The person saves it as .xlsx or CSV. */
  "IMPORT_FILE_OLD_FORMAT",
  /** The workbook asks for a password. */
  "IMPORT_FILE_PASSWORD",
  "IMPORT_FILE_UNREADABLE",
  "IMPORT_FILE_EMPTY",
  /** More bytes, sheets, rows or columns than one import takes; `metadata` names which and the limit. */
  "IMPORT_FILE_TOO_LARGE",
  /**
   * The same file, byte for byte, already has an import of this kind.
   * `metadata.importId` names it when the caller may open it.
   */
  "IMPORT_FILE_ALREADY_USED",
  /** The company's records changed since the person read the check screen, so its numbers are no longer true. */
  "IMPORT_CHANGED",
  /** Confirming with an open question, or with no row ready. */
  "IMPORT_NOT_READY",
  /** One import per company is saved at a time (ADR-0021); also changing one while it is being saved. */
  "IMPORT_ALREADY_RUNNING",
  /** Its columns can no longer change, and it can no longer be put away: records were saved from it. */
  "IMPORT_ALREADY_CONFIRMED",
  /** Correcting a row that is already a record. The record itself is where it is corrected now. */
  "IMPORT_ROW_SAVED",
  /**
   * An imported opening stock whose store received the part between the
   * confirmation and the save. Adding both would count the shelf twice.
   */
  "STOCK_ALREADY_IN_STORE",
  /**
   * An imported expense or income that somebody recorded between the
   * confirmation and the save. Saving it too would count the money twice.
   */
  "ENTRY_RECORDED_SINCE",
] as const;

export type CommandErrorCode = (typeof COMMAND_ERROR_CODES)[number];

/** Stable machine-readable warning codes returned by successful commands. */
export const COMMAND_WARNING_CODES = [
  "EVIDENCE_MISSING",
  /**
   * A fuel expense for one vehicle says more litres than its tank holds
   * (#766). The entry is saved as typed and waits for someone to look at it.
   */
  "LITRES_ABOVE_TANK",
  "LATE_POSTING",
  "PERIOD_HAS_SUBMITTED_ENTRIES",
  "ACTIVITY_MISSING_START_READING",
  "ACTIVITY_MISSING_END_READING",
  "ACTIVITY_NO_LEGS",
  "ACTIVITY_MISSING_CREW",
  "ACTIVITY_NO_REVENUE",
  "ACTIVITY_OPEN_SEGMENT_AUTOCLOSED",
  "METER_READING_DECREASED",
  "POSTING_DEFERRED_PERIOD_LOCKED",
  /**
   * A fact replayed from an outbox landed in a branch that was deactivated
   * between capture and commit (§6). The record commits; this code is how the
   * command receipt keeps the discrepancy for reconciliation.
   */
  "BRANCH_INACTIVE_AT_COMMIT",
  /**
   * A release that went through on a completed work order while the signalement
   * that grounded the truck is still OPEN — the work was declared done but not
   * the problem. The release stands (#28 decouples the two); the signalement
   * still needs resolving or dismissing.
   */
  "GROUNDING_ISSUE_STILL_OPEN",
  /**
   * A person was marked inactive while their login still signs in: whoever may
   * not change that login leaves it to someone who may (#887).
   */
  "PERSON_LOGIN_STILL_ACTIVE",
  /**
   * The planned vehicle is on another planned or running trip whose booked
   * window overlaps this one (ADR-0012 §4). Warn, don't block: two short runs
   * fit in one day. `warningMetadata.VEHICLE_DOUBLE_BOOKED.tripIds` names them.
   */
  "VEHICLE_DOUBLE_BOOKED",
  /** The same for the planned driver; `warningMetadata.DRIVER_DOUBLE_BOOKED.tripIds`. */
  "DRIVER_DOUBLE_BOOKED",
  /**
   * The planned vehicle is grounded now (an open availability interval). The
   * release, not the booking, is the safety gate, so the booking stands.
   * Only while Maintenance is on.
   */
  "VEHICLE_GROUNDED",
  /** A planned trip started with a vehicle or driver other than the plan (ADR-0012 §5). */
  "TRIP_STARTED_OFF_PLAN",
  /**
   * An offline start replayed onto a trip the office had cancelled (ADR-0012
   * §5). The truck left, so the trip is revived; this code is also kept on
   * the trip's `discrepancy_codes`.
   */
  "TRIP_STARTED_AFTER_CANCELLATION",
  /**
   * An issue took the store's balance of the part below zero (#758). Warn,
   * don't block: the part left the shelf. The movement keeps the
   * NEGATIVE_BALANCE flag until a receipt or a count brings the balance back.
   */
  "STOCK_NEGATIVE_BALANCE",
  /**
   * A delivery held more than the purchase order still expects, or its order
   * was cancelled. The receipt is kept; the excess is on it as not accepted
   * and is not in the store.
   */
  "PURCHASE_RECEIPT_OVER_ORDER",
  /**
   * On a dispatch recorded before `TRANSFER_DISPATCH_OVER_LIMIT` refused it:
   * more was loaded than approved, or than the books said the source store
   * held. The excess is kept on that dispatch and moved no stock.
   */
  "TRANSFER_DISPATCH_OVER_STOCK",
  /**
   * More arrived than was still in transit. The excess is kept on the
   * confirmation and moved no stock: count the destination store.
   */
  "TRANSFER_ARRIVAL_OVER_DISPATCH",
  /** Not paid yet, and nobody said who is owed. The amount still shows in Money. */
  "PAYEE_NOT_NAMED",
] as const;

export type CommandWarningCode = (typeof COMMAND_WARNING_CODES)[number];

/**
 * The subset of warning codes an activity close may record on the row
 * (`activities.completeness_codes`) as well as return. One vocabulary, not two:
 * membership is proven at compile time by the satisfies below, so a code can
 * never exist on the row without also being a legal API warning.
 */
export const ACTIVITY_COMPLETENESS_CODES = [
  "ACTIVITY_MISSING_START_READING",
  "ACTIVITY_MISSING_END_READING",
  "ACTIVITY_NO_LEGS",
  "ACTIVITY_MISSING_CREW",
  "ACTIVITY_NO_REVENUE",
  "ACTIVITY_OPEN_SEGMENT_AUTOCLOSED",
] as const satisfies readonly CommandWarningCode[];

export type ActivityCompletenessCode = (typeof ACTIVITY_COMPLETENESS_CODES)[number];

/**
 * The warning codes a trip keeps forever on `activities.discrepancy_codes`
 * (ADR-0012 §1, §5), the same one-vocabulary rule as completeness codes.
 */
export const TRIP_DISCREPANCY_CODES = [
  "TRIP_STARTED_AFTER_CANCELLATION",
] as const satisfies readonly CommandWarningCode[];

export type TripDiscrepancyCode = (typeof TRIP_DISCREPANCY_CODES)[number];

/**
 * A booking's collisions (ADR-0012 §4): the warnings the plan and edit
 * commands return, recomputed by the planning read on every read and never
 * stored. One vocabulary with the command warnings.
 */
export const TRIP_CONFLICT_CODES = [
  "VEHICLE_DOUBLE_BOOKED",
  "VEHICLE_GROUNDED",
  "DRIVER_DOUBLE_BOOKED",
] as const satisfies readonly CommandWarningCode[];

export type TripConflictCode = (typeof TRIP_CONFLICT_CODES)[number];

export type ApiErrorCode = AuthErrorCode | ValidationErrorCode | CommandErrorCode | ReadErrorCode;

export interface ApiError {
  error: { code: ApiErrorCode; metadata?: Record<string, unknown> };
}
