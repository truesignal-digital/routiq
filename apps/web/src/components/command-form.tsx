import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react"
import { ArrowLeft } from "lucide-react"
import { useTranslation } from "react-i18next"

import { ErrorBanner } from "@/components/error-banner.js"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetTitle,
} from "@/components/ui/sheet"
import { useIsMobile } from "@/hooks/use-mobile"
import { errorMessage } from "@/lib/error-message.js"
import { useCommandLabel, type CommandLabelRef } from "@/commands/labels.js"
import { cn } from "@/lib/utils"

/**
 * Where a command form is hosted. `dialog` and `sheet` own their overlay;
 * `panel` renders inside an overlay the host already holds (a record panel's
 * page stack), so the host decides what closing means; `page` sits in the flow
 * of a screen.
 */
export type CommandSurface = "dialog" | "sheet" | "panel" | "page"

/**
 * The six form layouts (docs/design/consistency/form-layouts.html). Set by
 * `FormLayout`, which also picks the surface; it gives the header, body and
 * footer their fixed measures.
 */
export type FormLayoutKind =
  | "quick-entry"
  | "record"
  | "line-items"
  | "decision"
  | "long-capture"
  | "edit-in-place"

/** The record a panel form was opened from: the back arrow returns to it. */
export interface CommandFormBack {
  label: string
  onBack: () => void
}

/** A field the last submit left invalid, for the summary above the form. */
export interface FormIssue {
  name: string
  message: string
  focus: () => void
}

export interface CommandFormCopy {
  title: string
  body: string
}

type CommandFormChrome =
  | { surface: "page"; title?: ReactNode }
  | { surface: "dialog" | "sheet" | "panel"; title: ReactNode }

export type CommandFormProps = CommandFormChrome & {
  description?: ReactNode | undefined
  /** Sheet only: repeating rows (cost lines) take the 560 px Line items width. */
  width?: FormPanelWidth | undefined
  /** Panel only: the record this form belongs to. */
  back?: CommandFormBack | undefined
  /**
   * The last submit's error code. VERSION_CONFLICT and APPROVAL_REQUIRED
   * replace the form, because both are answers the operator has to read before
   * anything else; every other code is a banner above the untouched fields.
   */
  error?: string | undefined
  /** Fields the last submit left invalid; nothing was sent. */
  issues?: readonly FormIssue[] | undefined
  /** Codes that are information rather than failure, shown as a note. */
  informativeCodes?: readonly string[] | undefined
  /** Wording for the two replacing states, when the generic one is too vague. */
  conflict?: CommandFormCopy | undefined
  approval?: CommandFormCopy | undefined
  /**
   * Replaces the form once the command committed, when the host offers one
   * follow-up (Record again after a cancellation, #426). Close comes first,
   * the follow-up last.
   */
  done?: (CommandFormCopy & { action: { label: string; onClick: () => void } }) | undefined
  /** What "Refresh" does after a conflict. Defaults to dismissing the form. */
  onReload?: (() => void | Promise<void>) | undefined
  /**
   * The command this form sends. Its submit, pending and dismiss words come
   * from `commands.<name>` in the catalog, the same words every menu uses.
   */
  command: CommandLabelRef
  /** Refusals and cancellations: the submit takes the destructive variant. */
  tone?: "default" | "destructive" | undefined
  /** When dismissing means something other than going back, e.g. "Close" once part of the work is saved. */
  cancelLabel?: string | undefined
  /** A page form with nowhere to go back to has no cancel button. */
  hideCancel?: boolean | undefined
  ready: boolean
  submitting: boolean
  onSubmit: () => void
  onDismiss: () => void
  className?: string | undefined
  /** Set by `FormLayout`: the layout whose measures this form takes. */
  kind?: FormLayoutKind | undefined
  /** What happens after submit, left of the buttons (FormLayout forms). */
  hint?: ReactNode | undefined
  children: ReactNode
}

type Outcome = "form" | "conflict" | "approval"

function outcomeOf(error: string | undefined): Outcome {
  if (error === "VERSION_CONFLICT") return "conflict"
  if (error === "APPROVAL_REQUIRED") return "approval"
  return "form"
}

/**
 * One command form, rendered the same way on every surface: header, body,
 * footer, the error banner, and the two outcomes that replace the form. Each
 * form supplies only its fields and its submit.
 */
export function CommandForm(props: CommandFormProps) {
  const { surface, onDismiss } = props

  if (surface === "dialog") {
    return (
      <Dialog open onOpenChange={(open) => !open && onDismiss()}>
        {/* The fields scroll between the title and the footer, so neither
            leaves a window shorter than the form (#470). */}
        <DialogContent
          className={cn(
            "grid-rows-[auto_minmax(0,1fr)] overflow-hidden",
            props.kind === "decision" && "sm:max-w-[440px]",
            props.className,
          )}
        >
          <DialogHeader>
            <DialogTitle>{props.title}</DialogTitle>
            {props.description !== undefined && (
              <DialogDescription>{props.description}</DialogDescription>
            )}
          </DialogHeader>
          <CommandFormBody {...props} />
        </DialogContent>
      </Dialog>
    )
  }

  if (surface === "sheet") {
    return <CommandFormSheet {...props} />
  }

  if (surface === "panel") {
    return <CommandFormPanel {...props} />
  }

  return <CommandFormBody {...props} />
}

function CommandFormSheet(props: CommandFormProps) {
  return (
    <FormPanel onClose={props.onDismiss} width={props.width} className={props.className}>
      <CommandFormPanel {...props} />
    </FormPanel>
  )
}

export type FormPanelWidth = "record" | "line-items"

/**
 * The side panel's frame: a right sheet on desktop (440 px, 560 for Line
 * items), a bottom sheet on phone. Shared by every surface that hosts a form
 * in a sheet, so they all have one width and one close rule.
 */
export function formPanelClassName(
  isMobile: boolean,
  width: FormPanelWidth = "record",
): string {
  return cn(
    // The sticky footer (up to two lines of hint and the buttons) sits over the
    // scrolled content: a field scrolled or focused into view stops above it (#780).
    "gap-0 overflow-y-auto scroll-pb-28",
    isMobile
      ? "h-[92dvh] max-h-[92dvh] rounded-t-xl"
      : width === "line-items"
        ? "data-[side=right]:w-full data-[side=right]:sm:max-w-[560px]"
        : "data-[side=right]:w-full data-[side=right]:sm:max-w-[440px]",
  )
}

interface DiscardGuard {
  markTyped: () => void
  clear: () => void
  /** Runs `leave` now, or once the operator agrees to lose what they typed. */
  confirm: (leave: () => void) => void
}

const DiscardGuardContext = createContext<DiscardGuard | undefined>(undefined)

/**
 * Closing a form with typed data asks first. The host owning the sheet holds
 * the guard; the form marks it on any input and asks it before Cancel.
 */
export function useDiscardGuard() {
  const typed = useRef(false)
  const [leaving, setLeaving] = useState<(() => void) | undefined>()
  const guard = useMemo<DiscardGuard>(
    () => ({
      markTyped: () => {
        typed.current = true
      },
      clear: () => {
        typed.current = false
      },
      confirm: (leave) => {
        if (typed.current) setLeaving(() => leave)
        else leave()
      },
    }),
    [],
  )
  const dialog =
    leaving === undefined ? null : (
      <DiscardDialog
        onKeep={() => setLeaving(undefined)}
        onDiscard={() => {
          typed.current = false
          setLeaving(undefined)
          leaving()
        }}
      />
    )
  return { guard, dialog }
}

/** Wraps a sheet's content so the forms inside it report typing to the guard. */
export function DiscardGuardScope({
  guard,
  children,
}: {
  guard: DiscardGuard
  children: ReactNode
}) {
  return (
    <DiscardGuardContext.Provider value={guard}>
      <div className="contents" onInput={guard.markTyped}>
        {children}
      </div>
    </DiscardGuardContext.Provider>
  )
}

/** Cancel inside a guarded sheet asks before it drops typed data. */
export function useGuardedDismiss(onDismiss: () => void): () => void {
  const guard = useContext(DiscardGuardContext)
  return () => (guard === undefined ? onDismiss() : guard.confirm(onDismiss))
}

/**
 * The Decision dialog every guarded close asks: the dismiss button keeps the
 * form, the destructive one repeats its verb.
 */
function DiscardDialog({
  onKeep,
  onDiscard,
}: {
  onKeep: () => void
  onDiscard: () => void
}) {
  const { t } = useTranslation()
  return (
    <Dialog open onOpenChange={(open) => !open && onKeep()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t("commandForm.discardTitle")}</DialogTitle>
          <DialogDescription>{t("commandForm.discardBody")}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="flex-row justify-end">
          <Button type="button" variant="outline" className="flex-1 sm:flex-none" onClick={onKeep}>
            {t("commandForm.keepEditing")}
          </Button>
          <Button type="button" variant="destructive" className="flex-1 sm:flex-none" onClick={onDiscard}>
            {t("commandForm.discard")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * A form in the side panel, for forms that render their own fields and
 * footer. `onClose` runs when the operator closes the sheet (×, Escape, the
 * backdrop), after the discard question when something was typed.
 */
export function FormPanel({
  open = true,
  onClose,
  width,
  className,
  children,
}: {
  open?: boolean | undefined
  onClose: () => void
  width?: FormPanelWidth | undefined
  className?: string | undefined
  children: ReactNode
}) {
  const isMobile = useIsMobile()
  const { guard, dialog } = useDiscardGuard()

  // Each opening starts clean: what was typed last time is gone.
  useEffect(() => {
    if (open) guard.clear()
  }, [open, guard])

  return (
    <Sheet open={open} onOpenChange={(next) => !next && guard.confirm(onClose)}>
      <SheetContent
        side={isMobile ? "bottom" : "right"}
        className={cn(formPanelClassName(isMobile, width), className)}
      >
        <DiscardGuardScope guard={guard}>{children}</DiscardGuardScope>
        {dialog}
      </SheetContent>
    </Sheet>
  )
}

/** The header every panel form opens with: verb title, one-line description. */
export function FormPanelHeader({
  title,
  description,
}: {
  title: ReactNode
  description?: ReactNode | undefined
}) {
  return (
    <div className="border-b px-4 pt-3 pb-4 pr-12">
      <SheetTitle className="text-lg leading-snug font-semibold">{title}</SheetTitle>
      {description !== undefined && (
        <SheetDescription className="mt-1">{description}</SheetDescription>
      )}
    </div>
  )
}

/** Cancel in a panel form's footer: asks before it drops typed data. */
export function FormPanelCancel({
  onDismiss,
  children,
}: {
  onDismiss: () => void
  children: ReactNode
}) {
  const dismiss = useGuardedDismiss(onDismiss)
  return (
    <Button type="button" variant="outline" className="flex-1 sm:flex-none" onClick={dismiss}>
      {children}
    </Button>
  )
}

/** The panel's sticky footer: cancel, then submit last. */
export function FormPanelFooter({ children }: { children: ReactNode }) {
  return (
    <SheetFooter className="sticky bottom-0 z-20 flex-row justify-end gap-2 border-t bg-popover">
      {children}
    </SheetFooter>
  )
}

/** The panel page: a header with the way back, then the body and a sticky footer. */
function CommandFormPanel(props: CommandFormProps) {
  const { t } = useTranslation()

  return (
    <>
      <div
        className={cn(
          "border-b pr-12",
          props.kind === undefined ? "px-4 pt-3 pb-4" : "py-4 pl-[18px]",
        )}
      >
        {props.back !== undefined && (
          <button
            type="button"
            onClick={props.back.onBack}
            aria-label={t("commandForm.backTo", { record: props.back.label })}
            className="mb-3 flex max-w-full items-center gap-1.5 rounded-md py-0.5 text-left text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ArrowLeft className="size-4 shrink-0" aria-hidden />
            <span className="truncate font-medium">{props.back.label}</span>
          </button>
        )}
        <SheetTitle className="text-lg leading-snug font-semibold">
          {props.title}
        </SheetTitle>
        {props.description !== undefined && (
          <SheetDescription className={cn("mt-1", props.kind !== undefined && "text-[13px]")}>
            {props.description}
          </SheetDescription>
        )}
      </div>
      <CommandFormBody {...props} />
    </>
  )
}

/** The part every surface shares: the form, or the outcome that replaced it. */
function CommandFormBody(props: CommandFormProps) {
  const { t, i18n } = useTranslation()
  const label = useCommandLabel()
  const formId = useId()
  const formRef = useRef<HTMLFormElement>(null)
  const { surface, error, ready, submitting, onSubmit, onDismiss } = props
  const outcome = outcomeOf(error)
  const guard = useContext(DiscardGuardContext)
  const dismiss = useGuardedDismiss(onDismiss)
  // A record panel keeps its guard after this form goes back to the record.
  useEffect(() => () => guard?.clear(), [guard])
  // A dialog or a sheet takes the class on its overlay; a page or a panel
  // page has only the form to put it on.
  const bodyClassName =
    surface === "page" || surface === "panel" ? props.className : undefined

  if (props.done !== undefined) {
    const { done } = props
    return (
      <div className={cn(surfaceBodyClass(surface), bodyClassName)}>
        <div className={cn(surface === "panel" || surface === "sheet" ? "p-4" : undefined)}>
          <div role="status" className="rounded-lg bg-success/10 px-3 py-2 text-sm text-success-foreground">
            <p className="font-semibold">{done.title}</p>
            <p className="mt-1">{done.body}</p>
          </div>
        </div>
        <Footer surface={surface}>
          {[
            <Button key="close" type="button" variant="outline" className="flex-1 sm:flex-none" onClick={onDismiss}>
              {t("commandForm.close")}
            </Button>,
            <Button key="action" type="button" className="flex-1 sm:flex-none" onClick={done.action.onClick}>
              {done.action.label}
            </Button>,
          ]}
        </Footer>
      </div>
    )
  }

  if (outcome !== "form") {
    const copy =
      outcome === "conflict"
        ? (props.conflict ?? {
            title: t("commandForm.conflictTitle"),
            body: t("commandForm.conflictBody"),
          })
        : (props.approval ?? {
            title: t("commandForm.approvalTitle"),
            body: t("commandForm.approvalBody"),
          })
    const reload = async () => {
      if (props.onReload === undefined) onDismiss()
      else await props.onReload()
    }

    return (
      <div className={cn(surfaceBodyClass(surface), bodyClassName)}>
        <div className={cn(surface === "panel" || surface === "sheet" ? "p-4" : undefined)}>
          <div
            role={outcome === "conflict" ? "alert" : "status"}
            className={cn(
              "rounded-lg px-3 py-2 text-sm",
              outcome === "conflict"
                ? "bg-warning/10 text-warning-foreground"
                : "bg-info/10 text-info-foreground",
            )}
          >
            <p className="font-semibold">{copy.title}</p>
            <p className="mt-1">{copy.body}</p>
          </div>
        </div>
        <Footer surface={surface}>
          {outcome === "conflict" ? (
            <Button
              type="button"
              className="flex-1 sm:flex-none"
              onClick={() => void reload()}
            >
              {t("commandForm.reload")}
            </Button>
          ) : (
            <Button
              type="button"
              className="flex-1 sm:flex-none"
              onClick={onDismiss}
            >
              {t("commandForm.close")}
            </Button>
          )}
        </Footer>
      </div>
    )
  }

  const informative =
    error !== undefined && (props.informativeCodes ?? []).includes(error)

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    // A form opened over another (create a part from the receipt form) sits
    // in a portal; React would still bubble its submit to the form below.
    event.stopPropagation()
    if (!ready || submitting) return
    onSubmit()
  }

  // On a page the submit spans the column; in an overlay it sits in the footer.
  const submit = (
    <Button
      key="submit"
      type="submit"
      variant={props.tone === "destructive" ? "destructive" : "default"}
      form={formId}
      className={surface === "page" ? "flex-1" : "flex-1 sm:flex-none"}
      disabled={!ready || submitting}
    >
      {label(props.command, submitting ? "submitting" : "submit")}
    </Button>
  )
  const cancel = props.hideCancel ? null : (
    <Button
      key="cancel"
      type="button"
      variant="outline"
      className={surface === "page" ? undefined : "flex-1 sm:flex-none"}
      onClick={dismiss}
    >
      {props.cancelLabel ?? label(props.command, "dismiss")}
    </Button>
  )

  return (
    <form
      ref={formRef}
      id={formId}
      noValidate
      className={cn(surfaceBodyClass(surface), bodyClassName)}
      onSubmit={handleSubmit}
    >
      <div
        data-slot="command-form-body"
        className={cn(
          "flex flex-col gap-4",
          (surface === "panel" || surface === "sheet") &&
            (props.kind === undefined ? "p-4" : "px-[18px] py-4"),
          surface === "dialog" && "-mx-4 -my-1 min-h-0 overflow-y-auto px-4 py-1",
        )}
      >
        {surface === "page" && props.title !== undefined && (
          <p className="text-sm font-semibold">{props.title}</p>
        )}
        {surface === "page" && props.description !== undefined && (
          <p className="text-sm text-muted-foreground">{props.description}</p>
        )}
        {props.issues !== undefined && props.issues.length > 0 && (
          <ErrorSummary issues={props.issues} form={formRef} />
        )}
        {error !== undefined &&
          (informative ? (
            <p
              role="status"
              className="rounded-lg bg-info/10 px-4 py-3 text-sm text-info-foreground"
            >
              {errorMessage(i18n, error)}
            </p>
          ) : (
            <ErrorBanner code={error} />
          ))}
        {props.children}
      </div>
      {/* Submit is last on every surface, desktop and phone. */}
      <Footer surface={surface} kind={props.kind} hint={props.hint}>
        {[cancel, submit]}
      </Footer>
    </form>
  )
}

/**
 * What the last submit left to fix, named by each field's own label. It takes
 * focus when it appears, so a screen reader and a phone both land on it.
 */
function ErrorSummary({
  issues,
  form,
}: {
  issues: readonly FormIssue[]
  form: RefObject<HTMLFormElement | null>
}) {
  const { t } = useTranslation()
  const headingId = useId()
  const ref = useRef<HTMLElement>(null)
  useEffect(() => ref.current?.focus(), [])

  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-labelledby={headingId}
      className="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm outline-none"
    >
      <p id={headingId} className="font-semibold text-destructive">
        {t("commandForm.issues", { count: issues.length })}
      </p>
      <ul>
        {issues.map((issue) => {
          const field = fieldLabel(form.current, issue.name)
          return (
            <li key={issue.name}>
              <button
                type="button"
                className="min-h-11 text-left underline underline-offset-2"
                onClick={issue.focus}
              >
                {field === undefined
                  ? issue.message
                  : t("commandForm.issue", { field, message: issue.message })}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function fieldLabel(form: HTMLFormElement | null, name: string): string | undefined {
  const control = form?.elements.namedItem(name)
  const label = control instanceof HTMLElement ? (control as HTMLInputElement).labels?.[0] : undefined
  return label?.textContent?.replace(/\*\s*$/, "").trim() || undefined
}

function surfaceBodyClass(surface: CommandSurface): string {
  switch (surface) {
    case "dialog":
      return "flex min-h-0 flex-col gap-4"
    case "page":
      return "flex flex-col gap-4 rounded-xl border border-border bg-card p-4"
    case "panel":
    case "sheet":
      return "flex flex-1 flex-col"
  }
}

function Footer({
  surface,
  kind,
  hint,
  children,
}: {
  surface: CommandSurface
  kind?: FormLayoutKind | undefined
  hint?: ReactNode | undefined
  children: ReactNode
}) {
  if (kind !== undefined) return <LayoutFooter surface={surface} kind={kind} hint={hint}>{children}</LayoutFooter>
  if (surface === "dialog") {
    return <DialogFooter className="flex-row justify-end">{children}</DialogFooter>
  }
  if (surface === "page") return <div className="flex gap-2">{children}</div>
  return <FormPanelFooter>{children}</FormPanelFooter>
}

/**
 * A layout's footer: the hint on the left (above on a phone), Cancel then the
 * submit on the right. 64 px tall and sticky wherever the body scrolls.
 */
function LayoutFooter({
  surface,
  kind,
  hint,
  children,
}: {
  surface: CommandSurface
  kind: FormLayoutKind
  hint: ReactNode
  children: ReactNode
}) {
  const row = (
    <>
      {hint !== undefined && hint !== null && (
        <p data-slot="form-hint" className="line-clamp-2 text-xs text-muted-foreground sm:min-w-0 sm:flex-1">
          {hint}
        </p>
      )}
      <div
        className={cn(
          "flex w-full gap-2 sm:ml-auto sm:w-auto",
          // A decision's buttons stack on a phone, the verb last. A grid, because
          // the buttons' `flex-1` in a column shrinks them below their height.
          kind === "decision" && "grid sm:flex",
        )}
      >
        {children}
      </div>
    </>
  )
  const measures = "flex min-h-16 flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:gap-4"
  if (surface === "dialog") {
    return <DialogFooter className={cn(measures, "sm:justify-start")}>{row}</DialogFooter>
  }
  if (surface === "page") {
    return (
      <div
        data-slot="form-footer"
        className={cn(
          measures,
          kind === "long-capture" && "sticky bottom-0 z-20 border-t bg-background",
        )}
      >
        {row}
      </div>
    )
  }
  return (
    <SheetFooter
      data-slot="form-footer"
      className={cn(measures, "sticky bottom-0 z-20 border-t bg-popover px-[18px]")}
    >
      {row}
    </SheetFooter>
  )
}

/**
 * A value the form is fixed to, shown where its picker would be. The record
 * panel pins the vehicle; a decision pins the record it decides.
 */
export function PinnedField({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <p className="rounded-md bg-muted px-3 py-2 text-sm whitespace-pre-line">
        {children}
      </p>
    </div>
  )
}

/**
 * The reason a refusal or a cancellation must give: marked required, and
 * capped where every such command's contract caps it.
 */
export function ReasonField({
  id,
  label,
  value,
  onChange,
  placeholder,
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string | undefined
}) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>
        {label}
        <span aria-hidden className="text-destructive">
          *
        </span>
      </Label>
      <Textarea
        id={id}
        required
        aria-required
        maxLength={500}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}

type SubmissionResult = { ok: true } | { ok: false; code: string }

/**
 * The submit bookkeeping every command form repeats: one attempt at a time,
 * the last failure's code kept for the banner, cleared on the next attempt.
 */
export function useCommandSubmission() {
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string>()

  async function run<R extends SubmissionResult>(
    attempt: () => Promise<R>,
  ): Promise<R> {
    setError(undefined)
    setSubmitting(true)
    const result = await attempt()
    setSubmitting(false)
    const settled: SubmissionResult = result
    if (!settled.ok) setError(settled.code)
    return result
  }

  return { submitting, error, setError, run }
}
