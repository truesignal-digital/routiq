import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Hourglass,
  Info,
  Lock,
  OctagonAlert,
  ShieldAlert,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import type { AttentionSeverity } from "@routiq/contracts";
import { FilterChips, type ChipOption } from "@/components/filter-chips";
import { InfoButton } from "@/components/info-button.js";
import { EmptyState } from "@/components/page";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { useCommandLabel } from "../commands/labels.js";
import { recordNumberText } from "../lib/record-number.js";
import { DESTRUCTIVE_STEPS, STEP_COMMANDS, STEP_ICONS } from "./steps.js";
import { actionDef, headerActions } from "./actions.js";
import { useVehicle } from "./context.js";
import type { Lock as LockReason, OfferedStep, Step, VehicleActionKey } from "./model.js";

export type Tone = "neutral" | "success" | "warning" | "info" | "danger";

/**
 * Some messages carry a record that should be a link inside the sentence. The
 * translator places `{name}` where it goes; the sentence is rendered with a
 * sentinel in that slot and split around it, so the wording stays one message
 * in every language (no concatenated fragments).
 */
export function withNodes(
  render: (slots: Record<string, string>) => string,
  nodes: Record<string, ReactNode>,
): ReactNode {
  const slots = Object.fromEntries(Object.keys(nodes).map((name) => [name, `⁣${name}⁣`]));
  const text = render(slots);
  const parts = text.split(/⁣([a-zA-Z]+)⁣/);
  // A browser may break between plain text and an inline button, so "(" could
  // end one line and the link start the next (#435). Punctuation touching a
  // node joins it in one run that never breaks; the sentence stays as written.
  const out: ReactNode[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] ?? "";
    if (index % 2 === 0) {
      out.push(part);
      continue;
    }
    const before = String(out.pop() ?? "");
    const after = parts[index + 1] ?? "";
    const lead = /\S*$/.exec(before)?.[0] ?? "";
    const trail = /^\S*/.exec(after)?.[0] ?? "";
    const node = nodes[part] ?? part;
    out.push(before.slice(0, before.length - lead.length));
    out.push(
      lead === "" && trail === "" ? (
        <Fragment key={index}>{node}</Fragment>
      ) : (
        <span key={index} className="whitespace-nowrap">
          {lead}
          {node}
          {trail}
        </span>
      ),
    );
    parts[index + 1] = after.slice(trail.length);
  }
  return out;
}

export function Sep() {
  return (
    <span aria-hidden className="text-muted-foreground/50">
      ·
    </span>
  );
}

export function Count({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <span
      className="inline-flex h-5 items-center rounded-md bg-muted px-1.5 text-xs font-medium text-muted-foreground tabular-nums"
      {...(label === undefined ? {} : { "aria-label": label })}
    >
      {children}
    </span>
  );
}

export function LinkButton({
  onClick,
  children,
  className,
}: {
  onClick: () => void;
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className={cn(
        "rounded-sm font-medium text-foreground tabular-nums underline decoration-foreground/25 underline-offset-[3px] transition-colors hover:decoration-foreground focus-visible:outline-2 focus-visible:outline-ring",
        className,
      )}
    >
      {children}
    </button>
  );
}

const ICON_TONE_CLASS: Record<Tone, string> = {
  neutral: "bg-muted text-muted-foreground",
  info: "bg-muted text-foreground/80",
  danger: "bg-destructive/10 text-destructive",
  warning: "bg-warning/15 text-warning-foreground",
  success: "bg-success/15 text-success-foreground",
};

export function RowIcon({ icon: Icon, tone = "neutral" }: { icon: LucideIcon; tone?: Tone }) {
  return (
    <span className={cn("grid size-8 shrink-0 place-items-center rounded-md", ICON_TONE_CLASS[tone])}>
      <Icon className="size-4" aria-hidden />
    </span>
  );
}

export function SeverityIcon({
  severity,
  className,
}: {
  severity: AttentionSeverity;
  className?: string;
}) {
  const { t } = useTranslation();
  const Icon = severity === "CRITICAL" ? OctagonAlert : severity === "WARNING" ? TriangleAlert : Info;
  return (
    <Icon
      className={cn(
        "size-4 shrink-0",
        severity === "CRITICAL" && "text-destructive",
        severity === "WARNING" && "text-warning-foreground",
        severity === "INFO" && "text-info-foreground",
        className,
      )}
      role="img"
      aria-label={t(`vehicle.severity.${severity}`)}
    />
  );
}

export function SafetyMark() {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1 font-medium text-destructive">
      <ShieldAlert className="size-3.5" aria-hidden />
      {t("vehicle.maintenance.safetyCritical")}
    </span>
  );
}

export function CardHead({
  title,
  aside,
  description,
  className,
}: {
  title: ReactNode;
  aside?: ReactNode;
  description?: ReactNode;
  className?: string | undefined;
}) {
  return (
    <div className={cn("flex items-center justify-between gap-3 border-b px-4 py-3", className)}>
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-sm font-semibold">{title}</h2>
        {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      </div>
      {aside}
    </div>
  );
}

/** A tab's title and its single primary button; how its figures are worked out opens on a tap. */
export function TabHeader({
  title,
  info,
  action,
}: {
  title: ReactNode;
  info?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="mb-4 flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-2 desktop:min-h-9">
      <div className="flex items-center">
        <h2 className="text-base font-semibold">{title}</h2>
        {info !== undefined && <InfoButton className="ms-0">{info}</InfoButton>}
      </div>
      {action}
    </div>
  );
}

export function SubHead({
  title,
  count,
  info,
}: {
  title: string;
  count?: number | undefined;
  info?: string | undefined;
}) {
  return (
    <div className="mb-2.5 flex items-center">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        {title}
        {count !== undefined && <Count>{count}</Count>}
      </h3>
      {info !== undefined && <InfoButton className="ms-0">{info}</InfoButton>}
    </div>
  );
}

/** One row anatomy for every list: what it is · status · amount or date · "…". */
export function RecordRow({
  icon,
  title,
  detail,
  status,
  aside,
  menu,
  onOpen,
  muted = false,
}: {
  icon: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  status?: ReactNode;
  aside?: ReactNode;
  menu?: ReactNode;
  onOpen?: (() => void) | undefined;
  muted?: boolean;
}) {
  return (
    <li
      onClick={onOpen}
      className={cn(
        "grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-3 gap-y-2 px-4 py-3 md:grid-cols-[auto_minmax(0,1fr)_11.5rem_10rem_1.75rem] md:items-center md:gap-x-4",
        onOpen && "cursor-pointer transition-colors hover:bg-muted/40",
      )}
    >
      <div className="col-start-1 row-start-1">{icon}</div>
      <div className="col-start-2 row-start-1 min-w-0 self-center">
        {onOpen ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onOpen();
            }}
            className={cn(
              "rounded-sm text-left font-medium leading-snug focus-visible:outline-2 focus-visible:outline-ring",
              muted && "text-muted-foreground",
            )}
          >
            {title}
          </button>
        ) : (
          <p className="font-medium leading-snug">{title}</p>
        )}
        {detail && <div className="mt-0.5 text-xs text-muted-foreground">{detail}</div>}
      </div>
      {(status || aside) && (
        <div className="col-start-2 row-start-2 flex flex-wrap items-start justify-between gap-x-3 gap-y-1 md:contents">
          <div className="min-w-0 md:col-start-3 md:row-start-1">{status}</div>
          <div className="ml-auto shrink-0 text-right text-sm tabular-nums md:col-start-4 md:row-start-1">
            {aside}
          </div>
        </div>
      )}
      <div className="col-start-3 row-start-1 flex justify-end self-start md:col-start-5 md:self-center">
        {menu ??
          (onOpen ? (
            <ChevronRight className="mt-1.5 size-4 text-muted-foreground md:mt-0" aria-hidden />
          ) : null)}
      </div>
    </li>
  );
}

/** A locked step's reason, in words. */
export function useLockText() {
  const { t } = useTranslation();
  return (lock: LockReason) =>
    t(`vehicle.locked.${lock.key}`, {
      ...lock.params,
      ...(lock.ref === undefined ? {} : { ref: recordNumberText(t, lock.ref.kind, lock.ref.number) }),
    });
}

/** A step's name, from its command's words. */
export function useStepLabel() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  return (step: Pick<Step, "key"> & { record?: Step["record"] | undefined }) => {
    if (step.key === "review-entry") return t("vehicle.actions.review-entry.label");
    if (step.key === "create-work-order" && step.record?.kind === "issue") {
      return label({ command: "create-work-order", intent: "plan" });
    }
    return label(STEP_COMMANDS[step.key]);
  };
}

const CHIPS_IN_VIEW = 4;

/**
 * At most four filters in view, the others behind "More". A filter with
 * nothing behind it is left out, and the chosen one is always in view.
 */
export function TabFilters<K extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly ChipOption<K>[];
  value: K;
  onChange: (key: K) => void;
}) {
  const { t } = useTranslation();
  const useful = options.filter((option) => option.count !== 0 || option.key === value);
  const first = useful.slice(0, CHIPS_IN_VIEW);
  const chosen = useful.find((option) => option.key === value);
  const shown =
    chosen === undefined || first.includes(chosen) ? first : [...first.slice(0, CHIPS_IN_VIEW - 1), chosen];
  const rest = useful.filter((option) => !shown.includes(option));
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <FilterChips label={label} options={shown} value={value} onChange={onChange} layout="wrap" />
      {rest.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" className="text-muted-foreground" />}>
            {t("vehicle.moreFilters")}
            <ChevronDown aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {rest.map((option) => (
              <DropdownMenuItem key={option.key} onClick={() => onChange(option.key)}>
                {option.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

/** An empty tab: what will be here, and the one way to start. */
export function TabEmpty({
  icon,
  message,
  actionKey,
}: {
  icon: ReactNode;
  message: string;
  actionKey: VehicleActionKey;
}) {
  const stepLabel = useStepLabel();
  const { can, availability, runAction } = useVehicle();
  const offered = can(actionKey) && availability(actionKey).state === "enabled";
  return (
    <EmptyState
      icon={icon}
      message={message}
      {...(offered
        ? { action: { label: stepLabel({ key: actionKey }), onClick: () => runAction(actionKey) } }
        : {})}
    />
  );
}

/**
 * The one primary button a tab carries; it starts the action the way the
 * catalogue says. On a computer the page's own header may hold the same button
 * already; then the tab leaves it out.
 */
export function TabAction({ actionKey }: { actionKey: VehicleActionKey }) {
  const stepLabel = useStepLabel();
  const { can, availability, runAction, viewer } = useVehicle();
  if (!can(actionKey) || availability(actionKey).state !== "enabled") return null;
  const Icon = actionDef(actionKey).icon;
  return (
    <Button
      className={cn("desktop:h-9", headerActions(viewer).includes(actionKey) && "md:hidden")}
      onClick={() => runAction(actionKey)}
    >
      <Icon aria-hidden />
      {stepLabel({ key: actionKey })}
    </Button>
  );
}

/** The row's "…": its open steps first, then the locked ones with what they wait for. */
export function RowMenu({
  label,
  steps,
  onStep,
}: {
  label: string;
  steps: readonly OfferedStep[];
  onStep: (step: Step) => void;
}) {
  const { t } = useTranslation();
  const lockText = useLockText();
  const stepLabel = useStepLabel();
  if (steps.length === 0) {
    return <ChevronRight className="mt-1.5 size-4 text-muted-foreground md:mt-0" aria-hidden />;
  }
  const open = steps.filter((s) => s.lock === undefined);
  const locked = steps.filter((s) => s.lock !== undefined);
  return (
    <div onClick={(event) => event.stopPropagation()}>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="desktop-icon-sm"
              className="text-muted-foreground"
              aria-label={t("vehicle.rows.actionsFor", { record: label })}
            />
          }
        >
          <Ellipsis aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          {open.map(({ step }) => {
            const Icon = STEP_ICONS[step.key];
            return (
              <DropdownMenuItem
                key={step.key}
                className="py-1.5"
                variant={DESTRUCTIVE_STEPS.has(step.key) ? "destructive" : "default"}
                onClick={() => onStep(step)}
              >
                <Icon className={DESTRUCTIVE_STEPS.has(step.key) ? undefined : "text-muted-foreground"} aria-hidden />
                {stepLabel(step)}
              </DropdownMenuItem>
            );
          })}
          {open.length > 0 && locked.length > 0 && <DropdownMenuSeparator />}
          {locked.map(({ step, lock }) => (
            <DropdownMenuItem key={step.key} disabled className="items-start py-1.5">
              <Lock className="mt-0.5 text-muted-foreground" aria-hidden />
              <span className="grid">
                <span>{stepLabel(step)}</span>
                {lock && <span className="text-xs text-muted-foreground">{lockText(lock)}</span>}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Record panel pieces

export function DetailHeader({
  eyebrow,
  title,
  meta,
  description,
}: {
  eyebrow: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  description?: ReactNode;
}) {
  return (
    <div className="border-b px-4 pt-4 pb-4 pr-12">
      <p className="text-xs font-medium text-muted-foreground tabular-nums">{eyebrow}</p>
      <SheetTitle className="mt-1 text-lg leading-snug font-semibold">{title}</SheetTitle>
      {description && <SheetDescription className="mt-1">{description}</SheetDescription>}
      {meta && <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">{meta}</div>}
    </div>
  );
}

export function DetailSection({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {aside && <span className="text-xs text-muted-foreground">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

export function FactList({ rows }: { rows: ReadonlyArray<readonly [string, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-4 gap-y-2 text-sm">
      {rows.map(([label, value]) => (
        <Fragment key={label}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 font-medium">{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

const noteStyles = {
  muted: { className: "bg-muted/60 text-muted-foreground", Icon: Info },
  // Amber with an hourglass, as the vehicle header says "waiting for release" (#92, #500).
  warning: { className: "bg-warning/10 text-warning-foreground ring-1 ring-warning/30", Icon: Hourglass },
  danger: { className: "bg-destructive/5 text-destructive dark:bg-destructive/10", Icon: ShieldAlert },
} satisfies Record<string, { className: string; Icon: LucideIcon }>;

export function Note({
  children,
  tone = "muted",
}: {
  children: ReactNode;
  tone?: keyof typeof noteStyles;
}) {
  const { className, Icon } = noteStyles[tone];
  return (
    <p data-tone={tone} className={cn("flex gap-2 rounded-lg px-3 py-2.5 text-sm", className)}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}
