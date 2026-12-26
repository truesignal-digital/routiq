import type { ModuleCode } from "@routiq/contracts";
import { and, asc, eq, isNotNull, ne } from "drizzle-orm";
import type { AuthContext } from "../auth/types.js";
import { loadApprovalRules, matchApproval, type ApprovalRuleRow } from "../commands/approvals.js";
import { resolveCommand } from "../commands/dispatcher.js";
import { branches, commands, importRows, imports, importSheets } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { currentBusinessDate } from "../reads/business-date.js";
import { workspaceTimezone } from "../reads/workspace-day.js";
import { evaluateImport, type EvaluatedRow, type Evaluation, type Refusal } from "./evaluate.js";
import { importKind, type ImportField, type ImportKind, type KindContext, type PlannedCommand } from "./kind.js";
import { importRuns, type ImportRun } from "./run-state.js";

export interface LoadedImport {
  record: typeof imports.$inferSelect;
  sheets: readonly (typeof importSheets.$inferSelect)[];
  rows: readonly (typeof importRows.$inferSelect)[];
  kind: ImportKind;
  /** What the kind read of the company's own records. */
  refs: unknown;
  fields: readonly ImportField[];
  evaluation: Evaluation;
  /** What each ready row becomes, by row id. */
  plans: ReadonlyMap<string, RowPlan>;
  /** Ready rows whose record will wait for someone's approval. */
  waiting: ReadonlySet<string>;
  /** What the server answered when it last refused a row, by row id. */
  failures: ReadonlyMap<string, string>;
  /** Rows whose record is saved while something agreed about it, such as its odometer, is not. */
  unfinished: ReadonlySet<string>;
  run: ImportRun | undefined;
}

export interface RowPlan {
  recordId: string;
  commands: readonly PlannedCommand[];
}

/**
 * An import as it stands now, or undefined when there is none this member may
 * open: a member of some branches opens only what they prepared themselves.
 */
export async function loadImport(
  tx: TenantTx,
  auth: AuthContext,
  importId: string,
  options: { lock?: true } = {},
): Promise<LoadedImport | undefined> {
  const found = tx
    .select()
    .from(imports)
    .where(and(eq(imports.workspaceId, auth.workspaceId), eq(imports.id, importId), ne(imports.status, "DISCARDED")));
  const [record] = await (options.lock === true ? found.for("update") : found);
  if (record === undefined || !mayOpenImport(auth, record)) return undefined;
  const kind = importKind(record.kind);
  if (kind === undefined) throw new Error(`import of an unknown kind: ${record.kind}`);

  const sheets = await tx
    .select()
    .from(importSheets)
    .where(and(eq(importSheets.workspaceId, auth.workspaceId), eq(importSheets.importId, importId)))
    .orderBy(asc(importSheets.position));
  const rows = await tx
    .select()
    .from(importRows)
    .where(and(eq(importRows.workspaceId, auth.workspaceId), eq(importRows.importId, importId)))
    .orderBy(asc(importRows.sheetPosition), asc(importRows.line));
  const receipts = await tx
    .select({ rowId: commands.importRowId, status: commands.status, at: commands.executedAt, failureCode: commands.failureCode })
    .from(commands)
    .innerJoin(importRows, and(eq(importRows.workspaceId, commands.workspaceId), eq(importRows.id, commands.importRowId)))
    .where(and(eq(commands.workspaceId, auth.workspaceId), eq(importRows.importId, importId), isNotNull(commands.importRowId)))
    .orderBy(asc(commands.executedAt));
  const saved = new Map<string, number>();
  const failures = new Map<string, string>();
  for (const { rowId, status, at, failureCode } of receipts) {
    if (rowId === null) continue;
    // The first command of a plan makes the record, and the others need it.
    if (status === "EXECUTED") saved.set(rowId, (saved.get(rowId) ?? 0) + 1);
    else if (failureCode !== null && record.confirmedAt !== null && at >= record.confirmedAt) failures.set(rowId, failureCode);
  }

  const refs = await kind.load(tx, auth);
  const timezone = await workspaceTimezone(tx, auth.workspaceId);
  const input = {
    kind,
    refs,
    sheets,
    rows: rows.map((row) => ({
      id: row.id,
      sheet: row.sheetPosition,
      line: row.line,
      hidden: row.hidden,
      cells: row.cells,
      corrections: row.corrections,
      decision: row.decision,
      ...(row.recordId === null ? {} : { recordId: row.recordId }),
      saved: saved.has(row.id),
    })),
    answers: record.answers,
    today: currentBusinessDate(new Date(), timezone),
    timezone,
  };
  const first = evaluateImport(input);
  const recordIds = new Map(rows.map((row) => [row.id, row.recordId ?? row.id]));
  const planned = await planRows(tx, auth, kind, first.context, first.rows, recordIds);
  const evaluation = planned.refused.size === 0 ? first : evaluateImport({ ...input, refused: planned.refused });

  return {
    record,
    sheets,
    rows,
    kind,
    refs,
    fields: kind.fields(refs),
    evaluation,
    plans: planned.plans,
    waiting: planned.waiting,
    failures,
    unfinished: new Set(rows.filter((row) => row.plan !== null && saved.has(row.id) && (saved.get(row.id) ?? 0) < row.plan.length).map((row) => row.id)),
    run: (await importRuns(tx, auth.workspaceId, [importId])).get(importId),
  };
}

export function mayOpenImport(auth: AuthContext, record: { preparedByPrincipalId: string }): boolean {
  return auth.branchScope === "ALL" || record.preparedByPrincipalId === auth.principalId;
}

export function mayImport(auth: AuthContext, kind: ImportKind, modules: ReadonlySet<ModuleCode>): "ROLE_FORBIDDEN" | "MODULE_DISABLED" | undefined {
  if (!kind.roles.includes(auth.role)) return "ROLE_FORBIDDEN";
  return modules.has(kind.module) ? undefined : "MODULE_DISABLED";
}

/** Preparing an import and agreeing to it are two rights: only Direction agrees to old money. */
export function mayConfirm(auth: AuthContext, kind: ImportKind, modules: ReadonlySet<ModuleCode>): ReturnType<typeof mayImport> {
  return kind.confirmRoles?.includes(auth.role) === false ? "ROLE_FORBIDDEN" : mayImport(auth, kind, modules);
}

/**
 * Asks each ready row's own commands whether they would take it, so a refusal
 * is on the screen before the person confirms and not in the result.
 */
async function planRows(
  tx: TenantTx,
  auth: AuthContext,
  kind: ImportKind,
  context: KindContext<unknown>,
  rows: readonly EvaluatedRow[],
  recordIds: ReadonlyMap<string, string>,
): Promise<{ plans: Map<string, RowPlan>; waiting: Set<string>; refused: Map<string, Refusal> }> {
  const plans = new Map<string, RowPlan>();
  const waiting = new Set<string>();
  const refused = new Map<string, Refusal>();
  const rules = new Map<string, ApprovalRuleRow[]>();
  const shared = new Map<string, string>();
  const branchIds = new Map(
    (await tx.select({ id: branches.id, code: branches.code }).from(branches).where(eq(branches.workspaceId, auth.workspaceId))).map(
      (branch) => [branch.code, branch.id],
    ),
  );

  for (const row of rows) {
    if (row.state !== "READY") continue;
    const recordId = recordIds.get(row.id) ?? row.id;
    const sharedKey = kind.shared?.(row.values)?.key;
    const planned = kind.plan(row.values, recordId, context, sharedKey === undefined ? undefined : shared.get(sharedKey));
    let refusal: Refusal | undefined;
    for (const command of planned) {
      const answer = await ask(command);
      if (answer === "WAITS") waiting.add(row.id);
      else if (answer !== undefined) refusal ??= answer;
    }
    if (refusal === undefined) {
      plans.set(row.id, { recordId, commands: planned });
      if (sharedKey !== undefined && !shared.has(sharedKey)) shared.set(sharedKey, recordId);
    } else {
      refused.set(row.id, refusal);
      waiting.delete(row.id);
    }
  }
  return { plans, waiting, refused };

  async function ask({ name, version, payload }: PlannedCommand): Promise<Refusal | "WAITS" | undefined> {
    const definition = resolveCommand(name, version);
    if (definition.scope === "platform") throw new Error(`an import cannot plan ${name}`);
    const parsed = definition.payloadSchema.safeParse(payload);
    if (!parsed.success || !definition.allowedRoles.includes(auth.role)) return "NOT_ACCEPTED";
    const { branchCode, ...approval } = (await definition.approvalContext?.(tx, auth, parsed.data)) ?? {};
    const known = rules.get(name) ?? (await loadApprovalRules(tx, auth.workspaceId, name));
    rules.set(name, known);
    const branchId = approval.branchId ?? (branchCode === undefined ? undefined : branchIds.get(branchCode));
    const { outcome } = matchApproval(known, auth.role, { ...approval, ...(branchId === undefined ? {} : { branchId }) });
    if (approval.requiresReview !== true && outcome === "AUTO_APPROVED") return undefined;
    return definition.approvalMode === "SUBMIT" ? "WAITS" : "APPROVAL_RULE";
  }
}
