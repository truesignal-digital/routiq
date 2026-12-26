/**
 * §6's facts-vs-decisions rule, as data the client can act on.
 *
 * Physical facts captured offline are accepted with a discrepancy flag — a part
 * already left the shelf and a truck already made the trip; the server does not
 * get to reject reality. Decisions (approvals, locks, release-to-service,
 * disposal, activity close) always need a server round trip, so attempting one
 * offline must render "connexion requise", not an error.
 */
export const COMMAND_QUEUEABILITY = {
  // Facts — safe to hold in the outbox and replay.
  "register-asset": true,
  "add-or-renew-document": true,
  "record-warranty": true,
  "assign-asset": true,
  "register-person": true,
  "create-activity": true,
  "record-movement-leg": true,
  "record-meter-reading": true,
  "substitute-asset": true,
  "record-journey-sheet": true,
  "record-haulage-job-sheet": true,
  "record-expense": true,
  "record-revenue": true,
  "report-issue": true,
  /*
   * Resolving is the fault fixed on the spot — the mechanic tightened the
   * clamp on a roadside with no signal, and that happened whether or not the
   * server hears about it for an hour. The version it quotes still decides a
   * race with a dismissal.
   */
  "resolve-issue": true,
  "create-work-order": true,
  "complete-work-order": true,
  /* A remark written in the yard with no signal is still what the driver saw. */
  "add-note": true,
  /*
   * A receipt photographed offline is a fact about a spend already recorded;
   * attaching it changes nothing the entry says, so a late replay is harmless.
   */
  "attach-evidence": true,
  /*
   * Planned trips (ADR-0012 §5). A booking creates a new record with client
   * ids nobody else can have touched, like create-work-order; collisions come
   * back as warnings. A start is the truck leaving, which the server does not
   * get to reject.
   */
  "plan-trip": true,
  "start-planned-trip": true,
  /*
   * A part named in the store with no signal (#753): a new record with a
   * client id; a name another part already has is refused on replay
   * (INVENTORY_ITEM_NAME_TAKEN) and the technician picks the existing one.
   */
  "create-inventory-item": true,
  /*
   * Parts that arrived at the store (#757): a fact with client ids for the
   * movement and its invoice entry. The stock is in the store whatever the
   * invoice's approval; the expense waits in Money above the band.
   */
  "receive-stock": true,
  /*
   * Parts already on the shelf at go-live (docs/specs/stock.md, owner
   * decision 2026-12-15): a fact with a client id for the movement. It writes
   * nothing in Money, so a replay touches the store only.
   */
  "record-opening-stock": true,
  /*
   * Parts that left the store to a work order or a vehicle, and parts that
   * came back (#758): facts with client ids for the movement and its
   * allocation entry. Over the balance is flagged, never refused; a replay
   * into a locked current month is refused like an expense's (PERIOD_LOCKED).
   */
  "issue-stock": true,
  "return-stock": true,
  /*
   * A delivery against a purchase order: a fact with client ids for the
   * receipt, its movements and its entry. The order is read when it replays:
   * what it no longer expects is kept as not accepted, never refused.
   */
  "receive-purchase-order": true,
  /*
   * Stock that got off a truck: a fact with client ids. The server moves at
   * most what is in transit and keeps the rest on the record with a warning.
   */
  "confirm-transfer-arrival": true,
  /*
   * A count of a part on the shelf (#759): a fact with a client id. The
   * server stores the system quantity when the count arrives; a difference
   * waits for an Administrateur, so a replay never moves the balance by itself.
   */
  "count-stock": true,

  /*
   * Suppliers (ADR-0016). Registering is a fact: the driver at a station with
   * no signal creates it from the expense form, which picks its client id
   * before the server answers, and the expense queued behind it names it. A
   * duplicate name comes back as PARTY_NAME_TAKEN on replay. Editing the list
   * is a judgement on a record others may have changed, so it waits for the
   * server.
   */
  "register-supplier": true,
  "update-supplier": false,

  /*
   * Decisions — never queued.
   *
   * close-activity is listed in §6 by name. The sheets are queueable even though
   * they close the activity they create, and that is not a contradiction worth
   * rediscovering later: closing a job you did not create in the same
   * transaction is a judgement on a record whose current state the operator must
   * see. Transcribing a completed paper waybill is bookkeeping.
   */
  "close-activity": false,
  "reopen-activity": false,
  "commission-asset": false,
  "approve-entry": false,
  "reject-entry": false,
  "reverse-entry": false,
  /*
   * Both are checked against what is owed at that moment (ADR-0019). Held on a
   * phone, two people could each hand over the same money before either is told.
   */
  "record-payment": false,
  "reverse-payment": false,
  "lock-period": false,
  "reopen-period": false,
  "update-approval-threshold": false,
  // A company setting, Direction's decision like the approval bands.
  "set-summary-schedule": false,
  "update-company-details": false,
  "set-company-logo": false,
  "remove-company-logo": false,
  "set-company-theme": false,
  "create-category": false,
  "relabel-category": false,
  "deactivate-category": false,
  "reactivate-category": false,
  "create-branch": false,
  /*
   * Branch administration is a decision about where the workspace operates, and
   * a queued one settles the wrong way round: a deactivation replayed an hour
   * later would accept records into a branch the admin had already closed, and
   * the last-active-branch invariant is counted against state the device never
   * saw.
   */
  "rename-branch": false,
  "set-branch-status": false,

  /*
   * Member administration is decisions all the way down. Granting a login,
   * changing what someone may approve and revoking access are judgements about
   * who the workspace trusts, and each is a race only the server can settle: a
   * queued deactivation replayed an hour later would leave a revoked member
   * working in the meantime, and a queued role change could demote the last
   * admin against state the device never saw.
   */
  "add-member": false,
  "update-person": false,
  "update-member-role": false,
  "deactivate-member": false,
  "reactivate-member": false,
  "reset-member-pin": false,
  /*
   * Checked against the PIN on the server, and it ends the member's other
   * sessions: replayed later it could undo a reset made in between.
   */
  "change-my-pin": false,
  /* A person's own dashboards are a view, not a fact: saved with the server, like a setting. */
  "save-my-dashboard": false,
  "arrange-my-dashboard": false,
  "remove-my-dashboard": false,
  "link-person-login": false,
  "unlink-person-login": false,
  "cancel-work-order": false,
  "release-asset-to-service": false,
  /*
   * An edit of what the vehicle is, made against the version on screen. Held
   * in an outbox it would replay onto a record others may have changed since,
   * and the version check would refuse it anyway; the editor has to see the
   * current values.
   */
  "update-asset-details": false,
  /* An edit of a part against the version on screen, for the same reason. */
  "update-inventory-item": false,
  /*
   * Taking a receipt back is a correction of what was recorded, reversing its
   * invoice in Money too, like reverse-entry: it needs the current state.
   */
  "reverse-stock-receipt": false,
  /*
   * Deciding a count (#759) is a decision: it applies the difference to the
   * balance as it is at approval, so it needs the server.
   */
  "approve-stock-count": false,
  "reject-stock-count": false,
  /*
   * A purchase order draws its number and waits for a decision that others act
   * on, and every step after it checks the version on screen: all need the
   * server.
   */
  "submit-purchase-order": false,
  "approve-purchase-order": false,
  "reject-purchase-order": false,
  "self-approve-purchase-order": false,
  "cancel-purchase-order": false,
  "submit-transfer-order": false,
  "approve-transfer-order": false,
  "reject-transfer-order": false,
  "cancel-transfer-order": false,
  /*
   * A dispatch above what the books say the store holds is refused, so the
   * storekeeper has to hear it while the goods can still come off the truck.
   */
  "dispatch-transfer": false,
  "settle-transfer-discrepancy": false,
  /*
   * Edits of a planned trip against the version on screen, for the same
   * reason: a late replay would overwrite someone else's change or fail on the
   * version. Cancelling is a decision, like cancel-work-order (ADR-0012 §5).
   */
  "assign-trip": false,
  "reschedule-trip": false,
  "update-planned-trip": false,
  "cancel-planned-trip": false,

  /*
   * The two work-order decisions. A creation or a completion is a fact the
   * workshop can capture offline; deciding that the spend is authorized and
   * that the declared costs are accepted is a judgement about a record whose
   * current state the approver must see. Queuing either would let an approval
   * replayed an hour later land on a work order that had since been cancelled.
   */
  "approve-work-order": false,
  "approve-work-order-closure": false,
  /*
   * Their refusing pairs, for the same reason — and a dismissal is a judgement
   * that someone's report was wrong, made against the issue as it stands now.
   */
  "reject-work-order": false,
  "reject-work-order-completion": false,
  "dismiss-issue": false,
  /*
   * Changing the mark on a report someone may be resolving or dismissing right
   * now, quoted against the version on screen: raising grounds the vehicle
   * and lowering overrules a report, so both are judged against the issue as
   * it stands. A driver with no signal reports a new safety-critical problem
   * instead, which is a fact and queues.
   */
  "change-issue-severity": false,
  // Says who is on a problem now; an hour later somebody else may be.
  "take-issue": false,
  /*
   * A fact from the road, like report-issue: the driver found the same fault
   * where the phone had no signal. Asked again of a repair already sent back,
   * the replay is refused and says so.
   */
  "report-repair-not-fixed": true,
  /*
   * Not a fact about the road but an edit to a record someone else is about to
   * judge. It is valid only while the entry is still pending, and an approver
   * may decide it at any moment; a replay an hour later would meet a conflict
   * the author is no longer there to read. The author edits online, or has it
   * rejected and records it again.
   */
  "update-pending-entry": false,
  /*
   * Says "I have read the rules as they stand now". Replayed later, it could
   * acknowledge a change the member never saw; the notice is a server read
   * anyway, so dismissing it online costs nothing.
   */
  "acknowledge-approval-rules": false,
  /*
   * "I have seen Direction's note" said against the note as it stands, like
   * the rules notice. The To-do is a server read, so it costs nothing to
   * acknowledge online.
   */
  "acknowledge-note": false,
  /*
   * An import is prepared against what the server read in the file and what
   * the company already has. Both are only known online.
   */
  "start-import": false,
  "set-import-columns": false,
  "answer-import-questions": false,
  "correct-import-rows": false,
  "confirm-import": false,
  "discard-import": false,
  /*
   * Ends the version on screen. Replayed later it could end one that was
   * corrected in between, with nobody there to read the conflict.
   */
  "end-warranty": false,
} as const satisfies Record<string, boolean>;

export type QueueableCommandName = keyof typeof COMMAND_QUEUEABILITY;

export function isQueueable(commandName: string): boolean {
  return (
    COMMAND_QUEUEABILITY[commandName as QueueableCommandName] ??
    // Unknown commands are decisions until declared otherwise: a command that
    // slipped through undeclared must not be silently trusted to an outbox.
    false
  );
}
