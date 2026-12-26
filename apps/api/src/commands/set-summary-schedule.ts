import {
  COMPANY_SETTINGS_ROLES,
  DEFAULT_SUMMARY_SCHEDULE,
  setSummarySchedulePayload,
  type SetSummarySchedulePayload,
} from "@routiq/contracts";
import { lockCompanySettings, writeCompanySettings } from "./company-settings-writer.js";
import {
  appendAuditEvent,
  appendNoChangeAuditEvent,
  registerCommand,
  type CommandDefinition,
} from "./dispatcher.js";

/**
 * Company settings › Dashboard summary (#669): when the summary notice shows
 * on every Overview. The Director's and the Administrators', like every company
 * setting (ADR-0013, #711), and the whole workspace's whatever the caller's
 * branches. The workspace has no row until the first change, and its version
 * is 0 until then; the first change inserts the row at version 1. Choosing the schedule
 * already in force writes nothing but the command.no_change event (#153).
 */
const setSummarySchedule: CommandDefinition<SetSummarySchedulePayload> = {
  name: "set-summary-schedule",
  version: 1,
  module: "CORE",
  allowedRoles: COMPANY_SETTINGS_ROLES,
  payloadSchema: setSummarySchedulePayload,
  branchAuthorization: { kind: "workspace" },
  async execute(tx, ctx, envelope, payload) {
    const current = await lockCompanySettings(tx, ctx, envelope);
    const before = current.summarySchedule ?? DEFAULT_SUMMARY_SCHEDULE;
    if (before === payload.schedule) {
      await appendNoChangeAuditEvent(tx, ctx, envelope, { summarySchedule: payload.schedule });
      return { recordId: ctx.workspaceId, rowVersion: current.version };
    }

    const rowVersion = await writeCompanySettings(tx, ctx, envelope, current, { summarySchedule: payload.schedule });
    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "company-settings.summary-schedule-changed",
      entityType: "company_settings",
      entityId: ctx.workspaceId,
      beforeState: { summarySchedule: before },
      afterState: { summarySchedule: payload.schedule },
      changedFields: ["summarySchedule"],
    });
    return { recordId: ctx.workspaceId, rowVersion };
  },
};

registerCommand(setSummarySchedule);
