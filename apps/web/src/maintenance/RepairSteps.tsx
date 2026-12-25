import { Check, UserRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import { formatDateTime, formatRelativeTime } from "@/lib/format.js";
import { cn } from "@/lib/utils.js";
import { DISC, initialsOf, RepairStepBadge, STEP_ICONS, toneOf, useRepairStepLabel } from "./RepairStatusBadge.js";
import { repairProgress, type RepairFacts } from "./repair-progress.js";

/**
 * The whole way from the problem to the road: what is done, where it is now,
 * what is left. Where the box is narrow only the step it is on keeps its words;
 * a screen reader hears all of them either way.
 */
export function RepairSteps({ facts, className }: { facts: RepairFacts; className?: string }) {
  const { t, i18n } = useTranslation();
  const stepLabel = useRepairStepLabel();
  const { steps, current, outcome } = repairProgress(facts);
  if (outcome !== null) return <RepairStepBadge facts={facts} className={className ?? ""} />;
  const now = steps.find((step) => step.key === current);
  const ago = (at: string) => formatRelativeTime(at, i18n.resolvedLanguage);
  // "En réparation il y a 15 minutes" reads as if it were over: the step under way says when it began.
  const began = (key: string, state: string) => key === "repairing" && state === "now";
  const nowLabel =
    now?.at != null && began(current, "now")
      ? t("maintenance.steps.repairingSince", { ago: ago(now.at) })
      : stepLabel(current, facts.takenBy);

  return (
    <div data-slot="repair-steps" className={cn("@container", className)}>
      <ol aria-label={t("maintenance.steps.label")} className="flex">
        {steps.map(({ key, state, at }, index) => {
          const Icon = key === "taken" ? UserRound : STEP_ICONS[key];
          const reached = state !== "next";
          const label = stepLabel(key, facts.takenBy);
          const initials = key === "taken" && reached ? initialsOf(facts.takenBy?.displayName) : "";
          return (
            <li key={key} aria-current={state === "now" ? "step" : undefined} className="min-w-0 flex-1">
              <div className="flex items-center">
                <span aria-hidden className={cn("h-0.5 flex-1", index === 0 ? "bg-transparent" : reached ? "bg-success" : "bg-border")} />
                <span
                  aria-hidden
                  data-state={state}
                  className={cn(
                    "grid size-8 shrink-0 place-items-center rounded-full",
                    state === "done" && "bg-success/15 text-success-foreground",
                    state === "now" && DISC[toneOf(key, facts)],
                    state === "next" && "border border-dashed border-input text-muted-foreground",
                  )}
                >
                  {state === "done" ? (
                    <Check className="size-4" />
                  ) : initials !== "" ? (
                    <span className="text-xs font-semibold">{initials}</span>
                  ) : (
                    <Icon className="size-4" />
                  )}
                </span>
                <span
                  aria-hidden
                  className={cn("h-0.5 flex-1", index === steps.length - 1 ? "bg-transparent" : state === "done" ? "bg-success" : "bg-border")}
                />
              </div>
              <div
                className={cn(
                  "mt-1.5 hidden px-1 text-center text-xs leading-tight text-balance @lg:block",
                  state === "now" ? "font-semibold" : "text-muted-foreground",
                )}
              >
                {label}
                {at != null && (
                  <time dateTime={at} title={formatDateTime(at, i18n.resolvedLanguage)} className="mt-0.5 block font-normal text-muted-foreground">
                    {began(key, state) ? t("maintenance.steps.repairingSince", { ago: ago(at) }) : ago(at)}
                  </time>
                )}
              </div>
              <span className="sr-only @lg:hidden">{label}</span>
            </li>
          );
        })}
      </ol>
      <p aria-hidden className="mt-2 text-sm font-semibold @lg:hidden">
        {nowLabel}
        {now?.at != null && !began(current, "now") && <span className="ms-1.5 font-normal text-muted-foreground">{ago(now.at)}</span>}
      </p>
    </div>
  );
}
