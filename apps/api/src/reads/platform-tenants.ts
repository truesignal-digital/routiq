import {
  isModuleOn,
  MODULE_CODES,
  moduleToggleRefusal,
  TOGGLEABLE_MODULE_CODES,
  type ModuleCode,
  type ModuleToggleRefusal,
} from "@routiq/contracts";
import type {
  ConsoleChangeList,
  ConsoleModuleLock,
  ConsoleWorkspace,
  ConsoleWorkspaceList,
} from "@routiq/contracts/console";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Tx } from "../commands/dispatcher.js";
import type { Db } from "../db/client.js";
import {
  auditEvents,
  branches,
  operators,
  workspaceModules,
  workspaces,
  workspaceTemplates,
} from "../db/schema.js";
import { presetsOn } from "../templates/registry.js";
import {
  afterKeyset,
  bindText,
  decodeColumnCursor,
  decodeTimestampCursor,
  encodeKeysetCursor,
  keysetOrderBy,
  microsecondKey,
  timestampKeyset,
  type KeysetColumn,
} from "./cursor.js";

/**
 * What the Console reads about a company: its setup, field by field, as the
 * table in ADR-0020 allows. These are not `defineRead` reads, which answer
 * inside one company for one of its people. The routes in `console/server.ts`
 * declare the same fields, and `routiq_console` can select no other column.
 */

export const CONSOLE_PAGE_SIZE = 25;

const BY_NAME = { field: "name", direction: "asc" } as const;
const nameKeyset: KeysetColumn = {
  column: workspaces.name,
  bind: bindText,
  accepts: (value) => typeof value === "string" && isStorableText(value),
};

const NEWEST_FIRST = { field: "occurredAt", direction: "desc" } as const;
const occurredKeyset = timestampKeyset(auditEvents.occurredAt);

/** Our own changes. Provisioning and the first director's sign-in name the company's people. */
const CHANGE_KINDS = {
  "module.enabled": "module",
  "module.disabled": "module",
  "template_preset.enabled": "preset",
  "template_preset.disabled": "preset",
} as const;
type ChangeEvent = keyof typeof CHANGE_KINDS;

/** Postgres refuses a NUL in text, which would answer a typed address with a server error. */
const isStorableText = (value: string) => !value.includes("\0");

/** `undefined` when the cursor is not one this list gave out. */
export function listWorkspaces(db: Db, cursor: string | undefined): Promise<ConsoleWorkspaceList | undefined> {
  return readOnly(db, async (tx) => {
    const position = cursor === undefined ? undefined : decodeColumnCursor(cursor, BY_NAME, nameKeyset);
    if (cursor !== undefined && position === undefined) return undefined;

    const page = pageOf(
      await workspaceRows(
        tx,
        position && afterKeyset(nameKeyset, BY_NAME.direction, workspaces.id, position),
      ),
    );
    return {
      items: await withSetup(tx, page.rows),
      nextCursor: page.last ? encodeKeysetCursor(BY_NAME, page.last.name, page.last.id) : null,
    };
  });
}

export function readWorkspace(db: Db, slug: string): Promise<ConsoleWorkspace | undefined> {
  if (!isStorableText(slug)) return Promise.resolve(undefined);
  return readOnly(db, async (tx) => {
    const [workspace] = await withSetup(tx, await workspaceRows(tx, eq(workspaces.slug, slug)));
    return workspace;
  });
}

export function listChanges(
  db: Db,
  slug: string,
  cursor: string | undefined,
): Promise<ConsoleChangeList | "UNKNOWN_WORKSPACE" | "BAD_CURSOR"> {
  if (!isStorableText(slug)) return Promise.resolve("UNKNOWN_WORKSPACE");
  return readOnly(db, async (tx) => {
    const position = cursor === undefined ? undefined : decodeTimestampCursor(cursor, NEWEST_FIRST);
    if (cursor !== undefined && position === undefined) return "BAD_CURSOR";
    const [workspace] = await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.slug, slug));
    if (!workspace) return "UNKNOWN_WORKSPACE";

    const page = pageOf(
      await tx
        .select({
          id: auditEvents.id,
          commandId: auditEvents.commandId,
          eventType: sql<ChangeEvent>`${auditEvents.eventType}`,
          occurredAt: auditEvents.occurredAt,
          occurredKey: microsecondKey(auditEvents.occurredAt),
          by: operators.displayName,
          moduleCode: sql<string | null>`${auditEvents.afterState} ->> 'moduleCode'`,
          presetCode: sql<string | null>`${auditEvents.afterState} ->> 'presetCode'`,
          enabled: sql<boolean>`(${auditEvents.afterState} ->> 'enabled')::boolean`,
          reason: sql<string | null>`${auditEvents.afterState} ->> 'reason'`,
        })
        .from(auditEvents)
        .leftJoin(operators, eq(operators.principalId, auditEvents.actorPrincipalId))
        .where(
          and(
            eq(auditEvents.workspaceId, workspace.id),
            eq(auditEvents.scope, "PLATFORM"),
            inArray(auditEvents.entityType, ["workspace_module", "workspace_template"]),
            inArray(auditEvents.eventType, Object.keys(CHANGE_KINDS)),
            position && afterKeyset(occurredKeyset, NEWEST_FIRST.direction, auditEvents.id, position),
          ),
        )
        .orderBy(...keysetOrderBy(occurredKeyset, NEWEST_FIRST.direction, auditEvents.id))
        .limit(CONSOLE_PAGE_SIZE + 1),
    );
    return {
      items: page.rows.map((row) => {
        const kind = CHANGE_KINDS[row.eventType];
        return {
          commandId: row.commandId,
          occurredAt: row.occurredAt.toISOString(),
          by: row.by,
          change: { kind, code: kind === "module" ? row.moduleCode : row.presetCode, enabled: row.enabled },
          reason: row.reason,
        } as ConsoleChangeList["items"][number];
      }),
      nextCursor: page.last ? encodeKeysetCursor(NEWEST_FIRST, page.last.occurredKey, page.last.id) : null,
    };
  });
}

/** One snapshot for all of a page's queries, so a switch made meanwhile shows whole or not at all. */
function readOnly<T>(db: Db, read: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(read, { accessMode: "read only", isolationLevel: "repeatable read" });
}

/** The extra row asked for says whether another page follows. */
function pageOf<T>(rows: T[]): { rows: T[]; last: T | undefined } {
  const page = rows.slice(0, CONSOLE_PAGE_SIZE);
  return { rows: page, last: rows.length > page.length ? page.at(-1) : undefined };
}

type WorkspaceRow = Awaited<ReturnType<typeof workspaceRows>>[number];

function workspaceRows(tx: Tx, where: SQL | undefined) {
  return tx
    .select({
      id: workspaces.id,
      slug: workspaces.slug,
      name: workspaces.name,
      createdAt: workspaces.createdAt,
    })
    .from(workspaces)
    .where(where)
    .orderBy(...keysetOrderBy(nameKeyset, BY_NAME.direction, workspaces.id))
    .limit(CONSOLE_PAGE_SIZE + 1);
}

async function withSetup(tx: Tx, rows: WorkspaceRow[]): Promise<ConsoleWorkspace[]> {
  const ids = rows.map((row) => row.id);
  if (ids.length === 0) return [];
  const presets = await tx
    .select({
      workspaceId: workspaceTemplates.workspaceId,
      presetCode: workspaceTemplates.presetCode,
      enabled: workspaceTemplates.enabled,
    })
    .from(workspaceTemplates)
    .where(inArray(workspaceTemplates.workspaceId, ids));
  const modules = await tx
    .select({
      workspaceId: workspaceModules.workspaceId,
      moduleCode: workspaceModules.moduleCode,
      enabled: workspaceModules.enabled,
    })
    .from(workspaceModules)
    .where(inArray(workspaceModules.workspaceId, ids));
  const agencies = await tx
    .select({
      workspaceId: branches.workspaceId,
      code: branches.code,
      name: branches.name,
      active: branches.active,
    })
    .from(branches)
    .where(inArray(branches.workspaceId, ids))
    .orderBy(branches.name, branches.code);

  return rows.map(({ id, slug, name, createdAt }) => {
    const own = <T extends { workspaceId: string }>(all: T[]) => all.filter((row) => row.workspaceId === id);
    return {
      slug,
      name,
      createdAt: createdAt.toISOString(),
      presets: presetsOn(own(presets)),
      modules: moduleSwitches(own(modules)),
      branches: own(agencies).map(({ code, name, active }) => ({ code, name, active })),
    };
  });
}

/** Asks the rule the switch itself is held to, so a lock shown is a switch that would be refused. */
function moduleSwitches(rows: { moduleCode: ModuleCode; enabled: boolean }[]): ConsoleWorkspace["modules"] {
  const byCode = new Map(rows.map((row) => [row.moduleCode, row]));
  const on = new Set(MODULE_CODES.filter((code) => isModuleOn(code, byCode.get(code))));
  return TOGGLEABLE_MODULE_CODES.map((code) => ({
    code,
    enabled: on.has(code),
    lock: lockOf(moduleToggleRefusal(code, !on.has(code), on)),
  }));
}

function lockOf(refusal: ModuleToggleRefusal | undefined): ConsoleModuleLock | null {
  switch (refusal?.code) {
    case undefined:
      return null;
    case "MODULE_ALWAYS_ON":
      return { code: refusal.code, modules: [] };
    case "MODULE_STILL_REQUIRED":
      return { code: refusal.code, modules: refusal.metadata.requiredBy };
    case "MODULE_DEPENDENCY_DISABLED":
      return { code: refusal.code, modules: refusal.metadata.requires };
  }
}
