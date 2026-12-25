import { Check } from "lucide-react";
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
  const nowLabel = stepLabel(current, facts.takenBy);
  const ago = (at: string) => formatRelativeTime(at, i18n.resolvedLanguage);

  return (
    <div data-slot="repair-steps" className={cn("@container", className)}>
      <ol aria-label={t("maintenance.steps.label")} className="flex">
        {steps.map(({ key, state, at }, index) => {
          const Icon = key === "taken" ? null : STEP_ICONS[key];
          const reached = state !== "next";
          const label = stepLabel(key, facts.takenBy);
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
                  ) : Icon === null ? (
                    <span className="text-xs font-semibold">{reached ? initialsOf(facts.takenBy?.displayName) || "?" : "?"}</span>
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
                    {ago(at)}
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
        {now?.at != null && <span className="ms-1.5 font-normal text-muted-foreground">{ago(now.at)}</span>}
      </p>
    </div>
  );
}
