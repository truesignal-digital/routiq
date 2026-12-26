import { useCallback } from "react";
import type { TFunction } from "i18next";
import type { HistoryActor } from "@routiq/contracts";
import { Ban, CircleCheck, CircleX, Hourglass, ShieldCheck, TriangleAlert, Undo2, UserRound, Wrench, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { StatusBadge, type StatusBadgeTone } from "@/components/status-badge.js";
import { useMeContext } from "@/auth/me.js";
import { cn } from "@/lib/utils.js";
import {
  repairProgress,
  type RepairFacts,
  type RepairOutcome,
  type RepairStepKey,
} from "./repair-progress.js";

export const STEP_ICONS: Record<Exclude<RepairStepKey, "taken">, LucideIcon> = {
  reported: TriangleAlert,
  sentBack: Undo2,
  authorization: Hourglass,
  repairing: Wrench,
  signOff: Hourglass,
  repaired: CircleCheck,
  onTheRoad: ShieldCheck,
};

const STEP_TONES: Record<RepairStepKey, StatusBadgeTone> = {
  reported: "warning",
  sentBack: "danger",
  taken: "info",
  authorization: "warning",
  repairing: "info",
  signOff: "warning",
  repaired: "success",
  onTheRoad: "success",
};

const OUTCOMES: Record<RepairOutcome, { tone: StatusBadgeTone; icon: LucideIcon }> = {
  dismissed: { tone: "neutral", icon: Ban },
  refused: { tone: "danger", icon: CircleX },
  cancelled: { tone: "neutral", icon: Ban },
};

export const toneOf = (key: RepairStepKey, facts: RepairFacts): StatusBadgeTone =>
  key === "reported" && facts.problem?.safetyCritical === true ? "danger" : STEP_TONES[key];

/** "Hervé Mbarga" → "HM": the two letters a colleague is known by. */
export function initialsOf(name: string | null | undefined): string {
  const words = (name ?? "").split(/[\s-]+/).filter((word) => /\p{L}/u.test(word));
  return [words[0], words.length > 1 ? words.at(-1) : undefined]
    .map((word) => (word === undefined ? "" : ([...word][0] ?? "").toLocaleUpperCase()))
    .join("");
}

/** The step itself as a disc: the head of a group of rows that stand there. */
export function RepairStepMark({ step, tone = STEP_TONES[step] }: { step: Exclude<RepairStepKey, "taken">; tone?: StatusBadgeTone }) {
  const Icon = STEP_ICONS[step];
  return (
    <span aria-hidden className={cn("grid size-7 shrink-0 place-items-center rounded-full", DISC[tone])}>
      <Icon className="size-4" />
    </span>
  );
}

/** The person as a small disc; the words beside it carry the name. */
export function PersonMark({ name, className }: { name: string | null | undefined; className?: string }) {
  const initials = initialsOf(name);
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-4 shrink-0 place-items-center rounded-full bg-info text-[0.5rem] leading-none font-semibold text-black",
        className,
      )}
    >
      {initials === "" ? <UserRound className="size-2/3" /> : initials}
    </span>
  );
}

/** The words of a step: "Vous y travaillez", "Hervé M. s'en occupe", "En réparation". */
export function useRepairStepLabel() {
  const { t } = useTranslation();
  const me = useMeContext();
  return (key: RepairStepKey, takenBy: HistoryActor | null) => stepWords(t, key, takenBy, me?.principalId);
}

function stepWords(t: TFunction, key: RepairStepKey, takenBy: HistoryActor | null, viewerId: string | undefined): string {
  if (key !== "taken") return t(`maintenance.steps.${key}`);
  if (takenBy === null) return t("maintenance.steps.takenByNobody");
  if (takenBy.principalId !== null && takenBy.principalId === viewerId) return t("maintenance.steps.takenByYou");
  return t("maintenance.steps.taken", { name: takenBy.displayName ?? t("history.actor.unknown") });
}

/** Where it stands in words alone, naming the person: an exported file is read by others. */
export function useRepairStepText() {
  const { t } = useTranslation();
  return useCallback(
    (facts: RepairFacts): string => {
      const { current, outcome } = repairProgress(facts);
      return outcome === null ? stepWords(t, current, facts.takenBy, undefined) : t(`maintenance.steps.${outcome}`);
    },
    [t],
  );
}

/** Where it stands, in one badge: what a list, a row and a record's header show. */
export function RepairStepBadge({ facts, className }: { facts: RepairFacts; className?: string }) {
  const { t } = useTranslation();
  const stepLabel = useRepairStepLabel();
  const { current, outcome } = repairProgress(facts);
  if (outcome !== null) {
    return (
      <StatusBadge {...OUTCOMES[outcome]} className={className}>
        {t(`maintenance.steps.${outcome}`)}
      </StatusBadge>
    );
  }
  return (
    <StatusBadge
      tone={toneOf(current, facts)}
      icon={current === "taken" ? null : STEP_ICONS[current]}
      className={cn("max-w-full", className)}
    >
      {current === "taken" && <PersonMark name={facts.takenBy?.displayName} className="-ms-0.5" />}
      <span className="truncate">{stepLabel(current, facts.takenBy)}</span>
    </StatusBadge>
  );
}

export const DISC: Record<StatusBadgeTone, string> = {
  neutral: "bg-muted text-muted-foreground",
  success: "bg-success text-black",
  warning: "bg-warning text-black",
  info: "bg-info text-black",
  danger: "bg-destructive text-white dark:text-black",
};
