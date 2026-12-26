import type { CommandEnvelope, NotificationEvent, NotificationFacts } from "@routiq/contracts";
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { notifications } from "../../db/schema.js";
import type { CommandContext, Tx } from "../dispatcher.js";
import { COMMAND_NOTICES } from "./events.js";

/** One audit event of the running command, as the trail holds it. */
export interface RecordedEvent {
  eventType: string;
  entityType: string;
  entityId: string;
  afterState: unknown;
  changedFields: string[] | null;
}

export interface NoticeContext {
  tx: Tx;
  ctx: CommandContext;
  event: RecordedEvent;
  /** Loads once per command, however many records it touched. */
  once<T>(key: string, load: () => Promise<T>): Promise<T>;
}

/** What to tell, and whom. The writer never adds or removes a recipient but the actor. */
export type NoticeDraft = {
  [E in NotificationEvent]: {
    event: E;
    branchId: string;
    facts: NotificationFacts<E>;
    recipients: ReadonlyArray<{ membershipId: string; principalId: string }>;
  };
}[NotificationEvent];

export interface NoticeRule {
  /** Skips the rule for an event that changed nothing a reader was told. */
  appliesTo?: (event: RecordedEvent) => boolean;
  /**
   * Which earlier notices this event ends. By default those that commands wrote
   * about its own record, never one that waits for time to tell.
   */
  settles?: (event: RecordedEvent) => { entityId: string; events: readonly NotificationEvent[] };
  /**
   * Reads the record as the command leaves it, never the order of its events:
   * one command's events share a timestamp. Absent when the event only settles.
   */
  draft?: (notice: NoticeContext) => Promise<NoticeDraft | undefined>;
}

/** The record moved on and nobody is asked anything: earlier notices settle, no new one is written. */
export const SETTLES: NoticeRule = {};

const rules = new Map<string, NoticeRule>();

/**
 * How a module speaks to the bell (#756): it names the audit events of its own
 * records that ask somebody for something or answer them. Core never imports a
 * module, and a command cannot forget to notify, because its audit event is
 * compulsory already.
 */
export function registerNoticeRules(entityType: string, byEvent: Readonly<Record<string, NoticeRule>>): void {
  for (const [eventType, rule] of Object.entries(byEvent)) {
    const key = `${entityType}:${eventType}`;
    if (rules.has(key)) throw new Error(`notice rule already registered: ${key}`);
    rules.set(key, rule);
  }
}

/** A record whose branch is another record's: a repair is where its vehicle is. */
export interface FollowingRecord {
  entityType: string;
  entityId: string;
  /** What it still asks for, and the command that asked, null when no trail names it. Absent when nothing waits. */
  waiting?: { draft: NoticeDraft; askedByCommandId: string | null };
}

/** The module's own records that go where this one went, read after the move. */
export type BranchFollower = (notice: NoticeContext) => Promise<FollowingRecord[]>;

const followers = new Map<string, BranchFollower[]>();

/**
 * For an event that may change a record's branch. Several modules may follow
 * the same one, which is why this is not a notice rule.
 */
export function registerBranchFollower(entityType: string, eventType: string, follower: BranchFollower): void {
  const key = `${entityType}:${eventType}`;
  followers.set(key, [...(followers.get(key) ?? []), follower]);
}

export function hasNoticeRule(entityType: string, eventType: string): boolean {
  return rules.has(`${entityType}:${eventType}`);
}

/**
 * Settles and writes the notices of one command, inside its transaction: a
 * command that fails leaves none. Imported history settles but tells nobody,
 * or one file would ring every approver's bell thousands of times; the To do
 * list still holds what waits.
 */
export async function writeNotices(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  events: readonly RecordedEvent[],
): Promise<void> {
  const loaded = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, load: () => Promise<T>): Promise<T> => {
    const known = loaded.get(key);
    if (known !== undefined) return known as Promise<T>;
    const value = load();
    loaded.set(key, value);
    return value;
  };

  const matched = events.flatMap((event) => {
    const rule = rules.get(`${event.entityType}:${event.eventType}`);
    return rule === undefined || rule.appliesTo?.(event) === false ? [] : [{ event, rule }];
  });
  const imported = envelope.origin === "CSV_IMPORT";

  if (matched.length > 0) {
    await tx
      .update(notifications)
      .set({ settledAt: sql`now()` })
      .where(
        and(
          eq(notifications.workspaceId, ctx.workspaceId),
          or(
            ...matched.map(({ event, rule }) => {
              const ended = rule.settles?.(event) ?? { entityId: event.entityId, events: COMMAND_NOTICES };
              return and(eq(notifications.entityId, ended.entityId), inArray(notifications.event, [...ended.events]));
            }),
          ),
          isNull(notifications.settledAt),
        ),
      );
  }

  // Sequential: one transaction owns one connection.
  for (const { event, rule } of matched) {
    if (imported) break;
    const draft = await rule.draft?.({ tx, ctx, event, once });
    if (draft !== undefined) await insertNotices(tx, ctx, envelope, event, draft, envelope.commandId);
  }

  for (const event of events) {
    const branchId = branchMovedTo(event);
    if (branchId === undefined) continue;
    for (const follower of followers.get(`${event.entityType}:${event.eventType}`) ?? []) {
      const records = await follower({ tx, ctx, event, once });
      await moveNotices(tx, ctx, envelope, branchId, records, imported);
    }
  }
}

function branchMovedTo(event: RecordedEvent): string | undefined {
  if (!event.changedFields?.includes("branchId")) return undefined;
  const branchId = (event.afterState as { branchId?: unknown } | null)?.branchId;
  return typeof branchId === "string" ? branchId : undefined;
}

/**
 * A notice follows its record to the new branch, settled ones too: the old
 * branch stops seeing it, and whoever decides there now is asked, unless a
 * notice of the same request already waits for them.
 */
async function moveNotices(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  branchId: string,
  records: readonly FollowingRecord[],
  imported: boolean,
): Promise<void> {
  if (records.length === 0) return;
  await tx
    .update(notifications)
    .set({ branchId })
    .where(
      and(
        eq(notifications.workspaceId, ctx.workspaceId),
        inArray(notifications.entityId, records.map((record) => record.entityId)),
        ne(notifications.branchId, branchId),
      ),
    );
  if (imported) return;

  for (const { waiting, ...record } of records) {
    if (waiting === undefined) continue;
    const { draft, askedByCommandId } = waiting;
    const open = await tx
      .select({ membershipId: notifications.membershipId })
      .from(notifications)
      .where(
        and(
          eq(notifications.workspaceId, ctx.workspaceId),
          eq(notifications.entityId, record.entityId),
          eq(notifications.event, draft.event),
          isNull(notifications.settledAt),
        ),
      );
    const already = new Set(open.map((row) => row.membershipId));
    const recipients = draft.recipients.filter((member) => !already.has(member.membershipId));
    await insertNotices(tx, ctx, envelope, record, { ...draft, recipients }, askedByCommandId);
  }
}

async function insertNotices(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  record: { entityType: string; entityId: string },
  draft: NoticeDraft,
  /** Whose act the reader is told about: "Sent by". */
  createdByCommandId: string | null,
): Promise<void> {
  const recipients = new Set(
    draft.recipients
      .filter((member) => member.principalId !== ctx.principalId)
      .map((member) => member.membershipId),
  );
  if (recipients.size === 0) return;
  await tx
    .insert(notifications)
    .values(
      [...recipients].map((membershipId) => ({
        workspaceId: ctx.workspaceId,
        membershipId,
        event: draft.event,
        entityType: record.entityType,
        entityId: record.entityId,
        branchId: draft.branchId,
        moment: envelope.commandId,
        facts: draft.facts,
        createdByCommandId,
      })),
    )
    .onConflictDoNothing();
}
