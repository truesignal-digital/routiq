import { COMPANY_SETTINGS_ROLES, correctImportRowsPayload, type CorrectImportRowsPayload } from "@routiq/contracts";
import { changeImport, countRowsLeft, openImport, refuseWhileRunning, saveDecisions, unknownReference } from "./import-changes.js";
import { isRecord, TO_LEAVE_OUT, type GivenAnswer } from "../imports/evaluate.js";
import { loadImport, type LoadedImport } from "../imports/load.js";
import { plain } from "../imports/values.js";
import { appendAuditEvent, CommandError, registerCommand, type CommandDefinition } from "./dispatcher.js";

type Change = CorrectImportRowsPayload["changes"][number];
type Row = LoadedImport["evaluation"]["rows"][number];

/** What the person decided about the rows. The file's own cells stay as they were. */
const correctImportRows: CommandDefinition<CorrectImportRowsPayload> = {
  name: "correct-import-rows",
  version: 1,
  module: "CORE",
  allowedRoles: COMPANY_SETTINGS_ROLES,
  payloadSchema: correctImportRowsPayload,
  branchAuthorization: { kind: "workspace" },
  async execute(tx, ctx, envelope, payload) {
    const loaded = await openImport(tx, ctx, envelope, payload.importId);
    refuseWhileRunning(loaded);
    const evaluated = new Map(loaded.evaluation.rows.map((row) => [row.id, row]));
    const stored = new Map(loaded.rows.map((row) => [row.id, row]));
    const changed = new Map<string, { id: string; corrections: Record<string, string | null>; decision: "IMPORT" | "SKIP" | null }>();
    const draft = (id: string) => {
      const row = stored.get(id);
      if (row === undefined || !evaluated.has(id)) throw unknownReference("importRow", id);
      if (evaluated.get(id)?.state === "SAVED") throw new CommandError(409, "IMPORT_ROW_SAVED");
      const next = changed.get(id) ?? { id, corrections: { ...row.corrections }, decision: row.decision };
      changed.set(id, next);
      return next;
    };
    const correct = (id: string, field: string, value: string | null) => {
      const { corrections } = draft(id);
      // Typing back what the file says takes the correction away. An empty cell that takes the
      // value above it says something else, so emptying that one is a correction.
      const copied = loaded.evaluation.copied.get(id)?.has(field) === true;
      if (!copied && value === (evaluated.get(id)?.original[field] ?? null)) delete corrections[field];
      else corrections[field] = value;
    };

    for (const change of payload.changes) {
      if ("field" in change && !loaded.fields.some((field) => field.code === change.field)) {
        throw unknownReference("importField", change.field);
      }
      switch (change.type) {
        case "SAME_WORDS": {
          const same = loaded.evaluation.rows.filter((row) => saysTheSame(row, change));
          if (same.length === 0) throw unknownReference("importWords", change.from);
          for (const row of same) correct(row.id, change.field, change.to);
          break;
        }
        case "CELL":
          correct(change.rowId, change.field, change.value);
          break;
        case "DECISION":
          for (const id of change.rowIds) draft(id).decision = change.decision;
          break;
        case "BRING_BACK":
          draft(change.rowId).decision = "IMPORT";
          if (evaluated.get(change.rowId)?.leftOutBy?.seen !== change.seen) throw new CommandError(409, "IMPORT_CHANGED", { rowId: change.rowId });
          break;
      }
    }

    await saveDecisions(tx, loaded, [...changed.values()]);
    const answers = withBroughtBack(loaded, payload.changes.flatMap((change) => (change.type === "BRING_BACK" ? (evaluated.get(change.rowId) ?? []) : [])));
    const rowVersion = await changeImport(tx, loaded, answers === undefined ? {} : { answers });
    if (loaded.record.confirmedCounts !== null) await countRowsLeft(tx, loaded, await loadImport(tx, ctx, payload.importId));
    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "import.rows-corrected",
      entityType: "import",
      entityId: payload.importId,
      afterState: { rows: changed.size, changes: payload.changes.length },
      changedFields: ["rows"],
    });
    return { recordId: payload.importId, rowVersion };
  },
};

/** A row brought back by itself was decided on against what the person saw it compared with, and nothing that comes later. */
function withBroughtBack({ record, evaluation }: LoadedImport, rows: readonly Row[]): Record<string, GivenAnswer> | undefined {
  if (rows.length === 0) return undefined;
  const answers = { ...record.answers };
  for (const { id, leftOutBy } of rows) {
    if (leftOutBy === undefined) continue;
    const given = answers[leftOutBy.question];
    const earlier = typeof given === "object" ? given.rows : [];
    answers[leftOutBy.question] = { answer: TO_LEAVE_OUT, rows: [...new Set([...earlier, ...(evaluation.asked.get(leftOutBy.question)?.get(id) ?? [])])] };
  }
  return answers;
}

/** Also in the rows left out: a repeat that kept the old words would no longer equal the row it repeats. */
function saysTheSame(row: Row, { field, from }: Extract<Change, { type: "SAME_WORDS" }>): boolean {
  const unread = row.values[field] === undefined || row.issues.some((issue) => issue.field === field);
  return row.state !== "SAVED" && isRecord(row) && unread && plain(row.original[field] ?? "") === plain(from);
}

registerCommand(correctImportRows);
