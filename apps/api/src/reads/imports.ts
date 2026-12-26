import {
  COMPANY_SETTINGS_ROLES,
  importRowsQuery,
  type ImportKindsResponse,
  type ImportResponse,
  type ImportRow,
  type ImportRowsResponse,
  type ImportsResponse,
  type ImportSummary,
} from "@routiq/contracts";
import { and, desc, eq, ne } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import type { Db } from "../db/client.js";
import { imports, principals } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { rowsBehind, rowsToCompare } from "../imports/check.js";
import { isRecord, type EvaluatedRow } from "../imports/evaluate.js";
import { importKinds } from "../imports/kind.js";
import { loadImport, type LoadedImport } from "../imports/load.js";
import { importRuns, type ImportRun } from "../imports/run-state.js";
import { LINES_NAMED } from "../imports/totals.js";
import { cellText, plain } from "../imports/values.js";
import { defineRead } from "./define-read.js";
import { invalidRequest, notFound } from "./read-gate.js";

const IMPORTS_SHOWN = 50;
const ROWS_PER_PAGE = 50;
const FIRST_LINES = 12;
const EXAMPLES = 3;

/** The import screens (ADR-0021). Everything on them is worked out again on each read. */
export function registerImportReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  const deps = { db, requireAuth };
  const gate = { module: "CORE", roles: COMPANY_SETTINGS_ROLES } as const;

  defineRead(
    app,
    deps,
    { ...gate, path: "/v1/import-kinds", branchScope: "workspace" },
    async ({ auth, modules }): Promise<ImportKindsResponse> => ({
      kinds: importKinds()
        .filter((kind) => kind.roles.includes(auth.role))
        .map((kind) => ({
          code: kind.code as ImportKindsResponse["kinds"][number]["code"],
          module: kind.module,
          moduleOn: modules.has(kind.module),
        })),
    }),
  );

  defineRead(
    app,
    deps,
    { ...gate, path: "/v1/imports", branchScope: "per-record" },
    async ({ auth, read }): Promise<ImportsResponse> =>
      read(async (tx) => {
        const rows = await tx
          .select({ record: imports, preparedBy: principals.displayName })
          .from(imports)
          .innerJoin(principals, eq(principals.id, imports.preparedByPrincipalId))
          .where(
            and(
              eq(imports.workspaceId, auth.workspaceId),
              ne(imports.status, "DISCARDED"),
              auth.branchScope === "ALL" ? undefined : eq(imports.preparedByPrincipalId, auth.principalId),
            ),
          )
          .orderBy(desc(imports.createdAt), desc(imports.id))
          .limit(IMPORTS_SHOWN);
        const runs = await importRuns(tx, auth.workspaceId, rows.map((row) => row.record.id));
        return { imports: rows.map(({ record, preparedBy }) => summary(record, preparedBy, runs.get(record.id))) };
      }),
  );

  defineRead(
    app,
    deps,
    { ...gate, path: "/v1/imports/:id", branchScope: "per-record" },
    async ({ req, auth, read }): Promise<ImportResponse> =>
      read(async (tx) => {
        const loaded = await openForRead(tx, auth, req.params);
        const { record, evaluation, kind } = loaded;
        const [preparer] = await tx
          .select({ name: principals.displayName })
          .from(principals)
          .where(eq(principals.id, record.preparedByPrincipalId));
        const agreed = record.confirmedCounts;
        const counted = agreed === null ? undefined : await kind.saved(tx, auth.workspaceId, record.id);
        return {
          ...summary(record, preparer?.name ?? "", loaded.run),
          rowVersion: record.rowVersion,
          mayConfirm: kind.confirmRoles?.includes(auth.role) !== false,
          sheets: loaded.sheets.map((sheet) => sheetView(loaded, sheet)),
          fields: loaded.fields.map(({ code, label, type, required, derived, choices }) => ({
            code,
            ...(label === undefined ? {} : { label }),
            type,
            ...(required === undefined ? {} : { required }),
            ...(derived === undefined ? {} : { derived }),
            ...(choices === undefined
              ? {}
              : { choices: choices.map((choice) => ({ code: choice.code, labelFr: choice.labelFr, labelEn: choice.labelEn })) }),
          })),
          questions: evaluation.questions.map(({ options, about, ...question }) => ({
            ...question,
            ...(about === undefined ? {} : { about: [...about] }),
            ...(options === undefined ? {} : { options: [...options] }),
          })),
          counts: { ...evaluation.counts, waiting: loaded.waiting.size },
          blankLines: evaluation.blankLines,
          otherLines: evaluation.rows.filter((row) => !isRecord(row)).length,
          differing: evaluation.rows.filter((row) => row.state === "READY" && row.notes.some(({ code }) => code === "RECORD_SAYS")).length,
          totals: [...evaluation.totals],
          behind: rowsBehind(evaluation),
          compared: rowViews(loaded, rowsToCompare(evaluation)),
          problems: problems(loaded),
          groups: groups(loaded),
          ...(agreed === null || counted === undefined
            ? {}
            : {
                result: {
                  records: counted.records,
                  agreedRecords: agreed.records,
                  ...(counted.waiting === undefined ? {} : { waiting: counted.waiting }),
                  totals: counted.totals,
                  agreedTotals: agreed.totals,
                },
              }),
        };
      }),
  );

  defineRead(
    app,
    deps,
    { ...gate, path: "/v1/imports/:id/rows", branchScope: "per-record" },
    async ({ req, auth, read }): Promise<ImportRowsResponse> =>
      read(async (tx) => {
        const query = importRowsQuery.safeParse(req.query);
        if (!query.success) throw invalidRequest();
        const { state, cursor } = query.data;
        const loaded = await openForRead(tx, auth, req.params);
        const [sheet = -1, line = 0] = cursor?.split(".").map(Number) ?? [];
        const after = loaded.evaluation.rows.filter(
          (row) => (state === undefined || (row.state === state && isRecord(row))) && (row.sheet > sheet || (row.sheet === sheet && row.line > line)),
        );
        const page = after.slice(0, ROWS_PER_PAGE);
        const last = page.at(-1);
        return {
          rows: rowViews(loaded, page),
          ...(last !== undefined && after.length > page.length ? { nextCursor: `${last.sheet}.${last.line}` } : {}),
        };
      }),
  );
}

async function openForRead(tx: TenantTx, auth: AuthContext, params: unknown): Promise<LoadedImport> {
  const parsed = z.object({ id: z.uuid() }).safeParse(params);
  if (!parsed.success) throw invalidRequest();
  const loaded = await loadImport(tx, auth, parsed.data.id);
  if (loaded === undefined) throw notFound();
  return loaded;
}

function summary(record: LoadedImport["record"], preparedBy: string, run: ImportRun | undefined): ImportSummary {
  return {
    id: record.id,
    kind: record.kind as ImportSummary["kind"],
    fileName: record.fileName,
    status: record.confirmedAt === null ? "DRAFT" : "CONFIRMED",
    preparedBy,
    createdAt: record.createdAt.toISOString(),
    ...(record.confirmedAt === null ? {} : { confirmedAt: record.confirmedAt.toISOString() }),
    ...(run === undefined ? {} : { run }),
    ...(record.confirmedCounts?.left === undefined ? {} : { left: record.confirmedCounts.left }),
  };
}

function rowViews(loaded: LoadedImport, rows: readonly EvaluatedRow[]): ImportRow[] {
  const stored = new Map(loaded.rows.map((row) => [row.id, row]));
  return rows.map((row) => {
    const own = stored.get(row.id);
    const recordId = row.existingId ?? (row.state === "SAVED" ? own?.recordId : undefined);
    const failure = loaded.failures.get(row.id);
    const unsaved = row.state !== "SAVED" || loaded.unfinished.has(row.id);
    return {
      id: row.id,
      sheet: row.sheet,
      line: row.line,
      hidden: row.hidden,
      state: row.state,
      ...(row.reason === undefined ? {} : { reason: row.reason }),
      ...(row.repeats === undefined ? {} : { repeats: row.repeats }),
      ...(recordId == null ? {} : { recordId }),
      ...(row.leftOutBy === undefined ? {} : { seen: row.leftOutBy.seen }),
      ...(loaded.waiting.has(row.id) ? { waits: true as const } : {}),
      ...(failure === undefined || !unsaved ? {} : { failure }),
      original: { ...row.original },
      values: { ...row.values },
      corrected: { ...own?.corrections },
      issues: [...row.issues],
      notes: [...row.notes],
    };
  });
}

function sheetView({ rows }: LoadedImport, sheet: LoadedImport["sheets"][number]): ImportResponse["sheets"][number] {
  const own = rows.filter((row) => row.sheetPosition === sheet.position);
  const below = own.filter((row) => row.line > (sheet.headerLine ?? 0));
  return {
    position: sheet.position,
    name: sheet.name,
    hidden: sheet.hidden,
    included: sheet.included,
    headerLine: sheet.headerLine,
    rows: below.length,
    columns: sheet.columns.map(({ withheld, ...column }) => ({
      ...column,
      ...(withheld === true ? { withheld } : {}),
      examples: examplesOf(below, column.index),
    })),
    firstLines: own.slice(0, FIRST_LINES).map((row) => ({
      line: row.line,
      cells: row.cells.map((cell) => (cell === null ? "" : cellText(cell))),
    })),
  };
}

function examplesOf(rows: LoadedImport["rows"], index: number): string[] {
  const examples = new Set<string>();
  for (const { cells } of rows) {
    const cell = cells[index];
    const text = cell == null ? "" : cellText(cell).trim();
    if (text !== "") examples.add(text);
    if (examples.size === EXAMPLES) break;
  }
  return [...examples];
}

/** Only what one answer can settle: a plate, a code or a name is each row's own. */
function problems({ evaluation, fields }: LoadedImport): ImportResponse["problems"] {
  const shared = new Set(fields.filter((field) => field.type !== "text").map((field) => field.code));
  const found = new Map<string, ImportResponse["problems"][number]>();
  for (const row of evaluation.rows) {
    if (row.state !== "TO_FIX") continue;
    for (const { field, code, suggestion } of row.issues) {
      if (field === undefined || !shared.has(field)) continue;
      const words = row.original[field] ?? "";
      const key = JSON.stringify([field, code, plain(words)]);
      const problem = found.get(key) ?? { field, code, words, ...(suggestion === undefined ? {} : { suggestion }), rows: 0, lines: [] };
      problem.rows += 1;
      if (problem.lines.length < LINES_NAMED) problem.lines.push({ sheet: row.sheet, line: row.line });
      found.set(key, problem);
    }
  }
  return [...found.values()].sort((left, right) => right.rows - left.rows);
}

function groups({ evaluation, kind, refs }: LoadedImport): ImportResponse["groups"] {
  const counted = new Map<string, ImportResponse["groups"][number]>();
  for (const row of evaluation.rows) {
    if (row.state !== "READY") continue;
    for (const values of kind.groupsOf?.(row.values, refs) ?? [Object.fromEntries(kind.groupBy.map((field) => [field, String(row.values[field] ?? "")]))]) {
      const key = JSON.stringify(values);
      const group = counted.get(key) ?? { values, rows: 0 };
      group.rows += 1;
      counted.set(key, group);
    }
  }
  return [...counted.values()].sort((left, right) => right.rows - left.rows);
}
