import { answerImportQuestionsPayload, COMPANY_SETTINGS_ROLES, type AnswerImportQuestionsPayload } from "@routiq/contracts";
import { changeImport, countRowsLeft, openImport, refuseWhileRunning, unknownReference } from "./import-changes.js";
import { plainAnswers, TO_LEAVE_OUT, type GivenAnswer } from "../imports/evaluate.js";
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
    const { asked, questions } = loaded.evaluation;
    for (const { question: code, answer, seen } of payload.answers) {
      const shown = questions.find((question) => question.code === code)?.seen;
      // To let rows in, the person must have seen which rows, and what they were compared with.
      if (shown !== undefined && seen !== shown && (seen !== undefined || answer !== TO_LEAVE_OUT)) throw new CommandError(409, "IMPORT_CHANGED", { question: code });
    }
    const before = loaded.record.answers;
    const answers = {
      ...before,
      ...Object.fromEntries(
        Object.entries(given).map(([code, answer]): [string, GivenAnswer] => {
          const rows = asked.get(code);
          if (rows === undefined) return [code, answer];
          if (answer !== TO_LEAVE_OUT) return [code, { answer, rows: [...rows.values()].flat() }];
          // Leaving out again keeps the rows brought back one by one, never those an earlier answer let in.
          const earlier = before[code];
          return [code, { answer, rows: typeof earlier === "object" && earlier.answer === TO_LEAVE_OUT ? earlier.rows : [] }];
        }),
      ),
    };
    const rowVersion = await changeImport(tx, loaded, { answers });

    // One answer can open the next question, so they are checked against the import as it is with all of them.
    const after = await loadImport(tx, ctx, payload.importId);
    const settled: string[] = [];
    for (const [code, answer] of Object.entries(given)) {
      const question = after?.evaluation.questions.find((one) => one.code === code);
      const wasAsked = questions.some((one) => one.code === code);
      if (question?.seen !== undefined && !wasAsked && answer !== TO_LEAVE_OUT) throw new CommandError(409, "IMPORT_CHANGED", { question: code });
      // Answered with other questions that brought more rows into this one: it is asked again.
      if (question?.answer === answer || question?.changed !== undefined) continue;
      // One answer can also settle another question sent with it: rows left out are no longer asked about.
      if (question !== undefined || !wasAsked) throw unknownReference("importQuestion", code);
      settled.push(code);
    }
    if (settled.length > 0) {
      const kept = Object.fromEntries(Object.entries(answers).filter(([code]) => !settled.includes(code)));
      await changeImport(tx, loaded, { answers: kept });
    }

    await countRowsLeft(tx, loaded, after);

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "import.questions-answered",
      entityType: "import",
      entityId: payload.importId,
      beforeState: { answers: plainAnswers(before) },
      afterState: { answers: given },
      changedFields: ["answers"],
    });
    return { recordId: payload.importId, rowVersion };
  },
};

registerCommand(answerImportQuestions);
