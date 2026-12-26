import { answerImportQuestionsPayload, COMPANY_SETTINGS_ROLES, type AnswerImportQuestionsPayload } from "@routiq/contracts";
import { changeImport, countRowsLeft, openImport, refuseWhileRunning, unknownReference } from "./import-changes.js";
import { TO_LEAVE_OUT, type GivenAnswer } from "../imports/evaluate.js";
import { loadImport } from "../imports/load.js";
import { appendAuditEvent, CommandError, registerCommand, type CommandDefinition } from "./dispatcher.js";

/** One answer for the whole file, such as the branch of vehicles whose file names none. */
const answerImportQuestions: CommandDefinition<AnswerImportQuestionsPayload> = {
  name: "answer-import-questions",
  version: 1,
  module: "CORE",
  allowedRoles: COMPANY_SETTINGS_ROLES,
  payloadSchema: answerImportQuestionsPayload,
  branchAuthorization: { kind: "workspace" },
  async execute(tx, ctx, envelope, payload) {
    const loaded = await openImport(tx, ctx, envelope, payload.importId);
    refuseWhileRunning(loaded);
    const given = Object.fromEntries(payload.answers.map(({ question, answer }) => [question, answer]));
    for (const { question: code, rows } of payload.answers) {
      const asked = loaded.evaluation.questions.find((question) => question.code === code);
      if (rows !== undefined && asked !== undefined && asked.rows !== rows) throw new CommandError(409, "IMPORT_CHANGED", { question: code, rows: asked.rows });
    }
    const { rowsAsked } = loaded.evaluation;
    const answers = {
      ...loaded.record.answers,
      ...Object.fromEntries(
        Object.entries(given).map(([code, answer]): [string, GivenAnswer] => {
          const rows = rowsAsked.get(code);
          return [code, rows === undefined || answer === TO_LEAVE_OUT ? answer : { answer, rows }];
        }),
      ),
    };
    const rowVersion = await changeImport(tx, loaded, { answers });

    // One answer can open the next question, so they are checked against the import as it is with all of them.
    const after = await loadImport(tx, ctx, payload.importId);
    const settled: string[] = [];
    const opened: Record<string, GivenAnswer> = {};
    for (const [code, answer] of Object.entries(given)) {
      const question = after?.evaluation.questions.find((asked) => asked.code === code);
      // Answered with other questions that brought more rows into this one: it is asked again.
      if (question?.answer === answer || question?.added !== undefined) {
        const rows = after?.evaluation.rowsAsked.get(code);
        if (rows !== undefined && !rowsAsked.has(code) && answer !== TO_LEAVE_OUT) opened[code] = { answer, rows };
        continue;
      }
      // One answer can also settle another question sent with it: rows left out are no longer asked about.
      const wasAsked = loaded.evaluation.questions.some((asked) => asked.code === code);
      if (question !== undefined || !wasAsked) throw unknownReference("importQuestion", code);
      settled.push(code);
    }
    if (settled.length > 0 || Object.keys(opened).length > 0) {
      const kept = Object.fromEntries(Object.entries({ ...answers, ...opened }).filter(([code]) => !settled.includes(code)));
      await changeImport(tx, loaded, { answers: kept });
    }

    await countRowsLeft(tx, loaded, after);

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "import.questions-answered",
      entityType: "import",
      entityId: payload.importId,
      beforeState: { answers: loaded.record.answers },
      afterState: { answers: given },
      changedFields: ["answers"],
    });
    return { recordId: payload.importId, rowVersion };
  },
};

registerCommand(answerImportQuestions);
