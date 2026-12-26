import type { ApprovalChainStep, ApprovalRuleOverride, RoleApprovalChain } from "@routiq/contracts";
import type { TFunction } from "i18next";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingState } from "@/components/page";
import { Button } from "@/components/ui/button";
import { stepText } from "../approval-rules/chain-text.js";
import { useMeContext } from "../auth/me.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { useCommandLabel } from "../commands/labels.js";
import { formatDayLong, formatMoney } from "../lib/format.js";
import { ChangeThresholdsForm, companyChain } from "./ChangeThresholdsForm.js";
import {
  useApprovalThresholds,
  useInvalidateApprovalThresholds,
} from "./useApprovalThresholds.js";
import { WorkOrderRule } from "./WorkOrderRule.js";

function StepList({
  steps,
  currency,
  label,
}: {
  steps: readonly ApprovalChainStep[];
  currency: string;
  label: string;
}) {
  const { t } = useTranslation();
  return (
    <ul aria-label={label} className="flex flex-col gap-0.5 text-sm tabular-nums">
      {steps.map((step, index) => (
        <li key={`${step.outcome}-${step.upToMinor ?? "above"}`}>
          {stepText(t, steps, index, currency)}
        </li>
      ))}
    </ul>
  );
}

const sameSteps = (a: readonly ApprovalChainStep[], b: readonly ApprovalChainStep[]) =>
  JSON.stringify(a) === JSON.stringify(b);

/** One role's own chain; one list when its expenses and revenue meet the same one. */
function RoleChain({ entry, currency }: { entry: RoleApprovalChain; currency: string }) {
  const { t } = useTranslation();
  const roleName = t(`users.roles.${entry.role}`);
  const [first, ...rest] = entry.chains;
  const shared = first !== undefined && rest.every((chain) => sameSteps(chain.steps, first.steps));
  return (
    <div className="flex flex-col gap-1 px-4 py-3">
      <h4 className="text-sm font-medium">{roleName}</h4>
      {shared ? (
        <StepList steps={first.steps} currency={currency} label={roleName} />
      ) : (
        entry.chains.map((chain) => (
          <div key={chain.commandType} className="flex flex-col gap-0.5">
            <p className="text-xs text-muted-foreground">
              {t(`settings.approvals.kind.${chain.commandType}`)}
            </p>
            <StepList
              steps={chain.steps}
              currency={currency}
              label={t("settings.approvals.roleKind", {
                role: roleName,
                kind: t(`settings.approvals.kind.${chain.commandType}`),
              })}
            />
          </div>
        ))
      )}
    </div>
  );
}

/**
 * What a role's own entries meet instead of the company's chain, one sentence
 * each; nothing when they meet that chain, which the screen has already said.
 */
function roleExceptions(
  t: TFunction,
  entry: RoleApprovalChain,
  company: readonly ApprovalChainStep[],
  currency: string,
  withWorkOrders: boolean,
): string[] {
  const role = t(`users.roles.${entry.role}`);
  const differing = entry.chains.filter((chain) => !sameSteps(chain.steps, company));
  const everyKind = differing.length === entry.chains.length;
  const sentences = differing.map(({ commandType, steps }) => {
    if (everyKind && steps.every((step) => step.outcome === "POSTS_DIRECTLY")) {
      return t(
        withWorkOrders && entry.role === "DIRECTOR"
          ? "settings.approvals.exception.freeWithWorkOrders"
          : "settings.approvals.exception.free",
        { role },
      );
    }
    const peerOnly = steps.map((step) =>
      step.outcome === "FINANCE_PEER_APPROVES" ? { ...step, outcome: "FINANCE_APPROVES" as const } : step,
    );
    if (everyKind && sameSteps(peerOnly, company)) return t("settings.approvals.exception.peer", { role });
    const own = steps.map((_, index) => stepText(t, steps, index, currency)).join(" · ");
    return everyKind && differing.every((other) => sameSteps(other.steps, steps))
      ? t("settings.approvals.exception.steps", { role, steps: own })
      : t("settings.approvals.exception.stepsOf", {
          role,
          kind: t(`settings.approvals.kind.${commandType}`),
          steps: own,
        });
  });
  return [...new Set(sentences)];
}

function overrideText(t: TFunction, override: ApprovalRuleOverride, currency: string): string {
  return t("settings.approvals.override", {
    kind: t([`settings.approvals.kind.${override.commandType}`, "settings.approvals.kind.decision"]),
    scope: override.branchName ?? override.categoryCode ?? "",
    role: t(`users.roles.${override.requiredRole}`),
    bounded: override.amountMaxMinor === null ? "no" : "yes",
    amount: formatMoney(override.amountMaxMinor, { currency }),
  });
}

/**
 * Company settings → Approvals (#354): the rule for money and the one for work
 * orders, once each, then only what departs from them: a role whose own entries
 * meet something else, a branch or a category with its own amounts. The Director
 * or an Administrator changes the amounts here (#711); a change to the money
 * chain reaches members as the rules notice (#422). Each rule shows while its
 * module is on, so a company without Finance still sets its work-order limit.
 */
export function ApprovalSettings({ client = commandClient }: { client?: CommandClient }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const headingId = useId();
  const exceptionsId = useId();
  const modules = useMeContext()?.enabledModules ?? [];
  const withMoney = modules.includes("FINANCE");
  const withPurchasing = modules.includes("PURCHASING");
  const { data, isPending, isError, refetch } = useApprovalThresholds();
  const invalidate = useInvalidateApprovalThresholds();
  const [editing, setEditing] = useState(false);

  const recording = data?.recordingThresholdMinor ?? null;
  const ceiling = data?.financeCeilingMinor ?? null;
  const workOrderLimit = data?.workOrderThresholdMinor ?? null;
  const setByHand = recording === null || ceiling === null;
  const canChange = !setByHand && (withMoney || workOrderLimit !== null);
  const company =
    !withMoney || setByHand
      ? undefined
      : companyChain({ recordingThresholdMinor: recording, financeCeilingMinor: ceiling });
  const exceptions =
    data === undefined
      ? []
      : [
          ...(company === undefined
            ? []
            : [
                t("settings.approvals.exception.own"),
                ...data.roles.flatMap((entry) =>
                  roleExceptions(t, entry, company, data.currency, workOrderLimit !== null),
                ),
              ]),
          ...(withMoney || workOrderLimit === null
            ? []
            : [
                t("settings.approvals.exception.ownWorkOrder"),
                t("settings.approvals.exception.freeWorkOrders", { role: t("users.roles.DIRECTOR") }),
              ]),
          ...data.overrides.map((override) => overrideText(t, override, data.currency)),
        ];

  return (
    <section aria-labelledby={headingId} className="flex max-w-3xl flex-col gap-4">
      <h2 id={headingId} className="sr-only">
        {t("settings.approvals.title")}
      </h2>

      {isPending && <LoadingState label={t("settings.approvals.loading")} rows={2} />}
      {isError && (
        <ErrorState
          message={t("settings.approvals.loadFailed")}
          retryLabel={t("settings.retry")}
          onRetry={() => void refetch()}
        />
      )}

      {data !== undefined && (
        <>
          <div className="flex flex-col gap-4 rounded-xl border p-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex min-w-0 flex-col gap-4">
              {company !== undefined && (
                <div className="flex flex-col gap-1">
                  <h3 className="text-sm font-medium">{t("settings.approvals.ruleMoney")}</h3>
                  <StepList
                    steps={company}
                    currency={data.currency}
                    label={t("settings.approvals.ruleMoney")}
                  />
                </div>
              )}
              {setByHand && (withMoney || workOrderLimit !== null) && (
                <p className="text-sm text-muted-foreground">{t("settings.approvals.noBands")}</p>
              )}
              {!withMoney && !withPurchasing && workOrderLimit === null && (
                <p className="text-sm text-muted-foreground">{t("settings.approvals.nothing")}</p>
              )}
              {workOrderLimit !== null && (
                <div className="flex flex-col gap-1">
                  <h3 className="text-sm font-medium">{t("settings.approvals.ruleWorkOrders")}</h3>
                  <WorkOrderRule limitMinor={workOrderLimit} currency={data.currency} />
                </div>
              )}
              {withPurchasing && (
                <div className="flex flex-col gap-1">
                  <h3 className="text-sm font-medium">{t("settings.approvals.ruleOrders")}</h3>
                  <p className="text-sm">{t("settings.approvals.ordersRule")}</p>
                </div>
              )}
              {data.lastChange !== null && (
                <p className="text-xs text-muted-foreground">
                  {data.lastChange.changedBy === null
                    ? t("approvalRules.notice.changedByRoutiq", {
                        date: formatDayLong(data.lastChange.changedAt),
                      })
                    : t("approvalRules.notice.changedBy", {
                        name: data.lastChange.changedBy,
                        date: formatDayLong(data.lastChange.changedAt),
                      })}
                </p>
              )}
            </div>
            {canChange && (
              <Button variant="outline" className="shrink-0 self-start" onClick={() => setEditing(true)}>
                {label("update-approval-threshold")}
              </Button>
            )}
          </div>

          {withMoney && company === undefined && (
            <div className="flex flex-col gap-2">
              <h3 className="text-sm font-medium">{t("settings.approvals.byRole")}</h3>
              <div className="divide-y overflow-hidden rounded-xl border">
                {data.roles.map((entry) => (
                  <RoleChain key={entry.role} entry={entry} currency={data.currency} />
                ))}
              </div>
            </div>
          )}
          {exceptions.length > 0 && (
            <div className="flex flex-col gap-2">
              <h3 id={exceptionsId} className="text-sm font-medium">
                {t("settings.approvals.exceptions")}
              </h3>
              <ul
                aria-labelledby={exceptionsId}
                className="divide-y overflow-hidden rounded-xl border text-sm tabular-nums"
              >
                {exceptions.map((sentence) => (
                  <li key={sentence} className="px-4 py-3">
                    {sentence}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      {editing && data !== undefined && !setByHand && (
        <ChangeThresholdsForm
          current={data}
          withMoney={withMoney}
          recordingThresholdMinor={recording}
          financeCeilingMinor={ceiling}
          workOrderThresholdMinor={workOrderLimit}
          client={client}
          onDone={(saved) => {
            setEditing(false);
            if (saved) void invalidate();
          }}
          onReload={async () => {
            await invalidate();
            setEditing(false);
          }}
        />
      )}
    </section>
  );
}
