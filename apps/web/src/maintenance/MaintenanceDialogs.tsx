import { useEffect, useMemo, useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useFieldArray, useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  recordMeterReadingPayload,
  type cancelWorkOrderPayload,
  type ChangeIssueSeverityPayload,
  type CompleteWorkOrderInput,
  type IssueListItem,
  type releaseAssetToServicePayload,
  type WorkOrderStatus,
} from "@routiq/contracts";
import {
  CommandForm,
  ReasonField,
  useCommandSubmission,
  type CommandFormBack,
  type CommandSurface,
} from "@/components/command-form.js";
import { ChoiceField, ReadingField } from "@/components/form/fields.js";
import { FormOptional } from "@/components/form/form-layout.js";
import { Button } from "@/components/ui/button";
import { FileUpload } from "@/components/ui/file-upload";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { MoneyInput } from "@/components/money-input.js";
import { useMeContext } from "../auth/me.js";
import { useWorkspaceToday } from "../auth/workspace-day.js";
import { useActiveSession } from "../auth/store.js";
import { useMoneyRefresh } from "../lib/useMoneyRefresh.js";
import { manualCategories } from "../categories/manual.js";
import { useCategories } from "../categories/useCategories.js";
import { canAddWorkOrderCost } from "../finance/permissions.js";
import { aboutText } from "../finance/payments/PaymentForm.js";
import { leftWithYou, toSettlement, type WhoPaidDraft } from "../finance/payments/who-paid.js";
import { WhoPaidQuestion } from "../finance/payments/WhoPaidQuestion.js";
import { contributes } from "../modules/manifest.js";
import { IssuePartsForm } from "../stock/IssuePartsForm.js";
import { canIssueStock } from "../stock/permissions.js";
import { formatDate, formatMoney, localizedLabel } from "../lib/format.js";
import { cn } from "../lib/utils.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { useCommandLabel, type CommandName } from "../commands/labels.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { notifyCommandSuccess } from "../lib/notify.js";
import { NextStepLine } from "../next-step/NextStepLine.js";
import { Note } from "../vehicle/parts.js";
import { useAssetAttention } from "../vehicle/useVehicle.js";
import { useAnnounce } from "../next-step/useAnnounce.js";
import type { NextStepAsk } from "../next-step/useNextStep.js";
import { recordNumberText } from "@/lib/record-number.js";
import {
  defaultCostChoice,
  lineAmount,
  newCostLine,
  recordedCost,
  REPAIR_CATEGORY_CODE,
  toCompletionCost,
  type CostChoice,
  type CostLineDraft,
} from "./close-cost.js";
import { CreateWorkOrderForm } from "./CreateWorkOrderForm.js";
import { NotRepairedForm } from "./NotRepairedForm.js";
import { OpenOrdersNote } from "./OpenOrdersNote.js";
import { ReportIssueForm } from "./ReportProblemForm.js";
import { maintenanceQueryKey, useWorkOrder } from "./useMaintenance.js";
import { useWorkshopVehicle } from "./useWorkshopVehicle.js";

export { CreateWorkOrderForm };

type CancelWorkOrderPayload = z.infer<typeof cancelWorkOrderPayload>;
type ReleaseAssetPayload = z.infer<typeof releaseAssetToServicePayload>;
type DecisionPayload = Readonly<Record<string, string>>;

/**
 * What a decision or completion dialog needs to address one work order. No
 * currency: the command contracts pin it to XAF (`currencyCode` is a literal),
 * so carrying the row's own value here would only invite a payload the schema
 * rejects.
 */
export interface WorkOrderRef {
  id: string;
  /** The server's number (#608); null until it has one. */
  number: number | null;
  assetId: string;
  status: WorkOrderStatus;
  /** The signalement the order answers; null on preventive work. */
  issueId: string | null;
  /** §5.3 optimistic concurrency — quoted on every work-order mutation. */
  rowVersion: number;
}

/** What a decision on a signalement needs: the row, its version, what it says. */
export type IssueRef = Pick<IssueListItem, "id" | "rowVersion" | "description">;

export type WorkOrderDecision = "approve" | "reject" | "approve-completion" | "reject-completion";

/** Refusing a finished repair asks for more than a sentence: `NotRepairedForm`. */
type PlainWorkOrderDecision = Exclude<WorkOrderDecision, "reject-completion">;

export type IssueDecision = "resolve" | "dismiss";

export type MaintenanceDialog =
  | { kind: "none" }
  | { kind: "report-issue" }
  /** Opened from an issue row, the signalement is fixed and the asset with it. */
  | { kind: "create-work-order"; issue?: IssueListItem }
  | { kind: "decide-work-order"; decision: WorkOrderDecision; workOrder: WorkOrderRef }
  | { kind: "complete"; workOrder: WorkOrderRef }
  | { kind: "not-repaired"; workOrder: WorkOrderRef }
  | { kind: "cancel"; workOrder: WorkOrderRef }
  | { kind: "release"; subject: ReleaseSubject }
  | { kind: "decide-issue"; decision: IssueDecision; issue: IssueListItem }
  | { kind: "issue-severity"; raise: boolean; issue: IssueListItem };

/**
 * What every maintenance form takes from its host: where it renders, the
 * record it was opened from, and what to do once it is finished. `onDone` runs
 * after a commit (the host refreshes its own reads there), `onDismiss` after
 * either a commit or a cancel.
 */
export interface MaintenanceFormHost {
  surface: CommandSurface;
  client?: CommandClient | undefined;
  back?: CommandFormBack | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/**
 * Every maintenance write moves the queue, the signalements and the open
 * sheet's detail; one prefix covers all three (ADR-0001 — the server decides
 * what a row now says, never the client).
 */
function useMaintenanceCommit() {
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const refreshMoney = useMoneyRefresh();
  // A closed work order books its cost lines as entries (#725).
  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: maintenanceQueryKey(session?.workspaceSlug) }),
      refreshMoney(),
    ]);

  return {
    commit: async (successKey: string, warnings: readonly string[]) => {
      notifyCommandSuccess("maintenance", successKey, warnings);
      await invalidate();
    },
    invalidate,
  };
}

/** The labels and outcome wiring every maintenance form shares. */
function useMaintenanceChrome(host: MaintenanceFormHost) {
  const { t } = useTranslation();
  const { commit, invalidate } = useMaintenanceCommit();

  return {
    commit,
    invalidate,
    finish: () => {
      host.onDone?.();
      host.onDismiss();
    },
    chrome: {
      surface: host.surface,
      back: host.back,
      onReload: async () => {
        await invalidate();
        host.onDismiss();
      },
      onDismiss: host.onDismiss,
    },
  };
}

interface CloseFormValues {
  summary: string;
  problemFixed: "YES" | "NO" | undefined;
  lines: CostLineDraft[];
  odometer?: number | undefined;
}

/**
 * Closing a work order, with its cost (#81). The closer says what was done and
 * what it cost: one amount with everything else pre-filled (the repair
 * category, today, the truck, its branch, this order), or one of two explicit
 * alternatives. The expected cost is a hint, never a value. Costs already in
 * the books are shown first and nothing is added unless the closer says so.
 */
export function CompleteWorkOrderForm({
  workOrder,
  ...host
}: MaintenanceFormHost & { workOrder: WorkOrderRef }) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const locale = i18n.language;
  const { invalidate, chrome } = useMaintenanceChrome(host);
  const { done, announce } = useAnnounce();
  const submission = useCommandSubmission();
  const client = host.client ?? commandClient;
  const me = useMeContext();
  // role-config: recording cost is record-expense's right (the workshop's too).
  const canRecordCost = canAddWorkOrderCost(me?.role, me?.enabledModules);
  const detailQuery = useWorkOrder(workOrder.id);
  const detail = detailQuery.data;
  const categoriesQuery = useCategories("EXPENSE_CATEGORY", canRecordCost);
  const categories = manualCategories(categoriesQuery.data ?? []);
  const repairCategory = categories.find((category) => category.code === REPAIR_CATEGORY_CODE);
  // Loaded and without the repair category: the first line asks for one.
  const askCategory = categoriesQuery.isSuccess && repairCategory === undefined;
  const today = useWorkspaceToday();
  const [economicDate] = useState(today);
  const intent = useRef<CommandIntent<CompleteWorkOrderInput> | undefined>(undefined);
  const [uploading, setUploading] = useState<Record<string, boolean>>({});
  const vehicle = useWorkshopVehicle(workOrder.assetId, client);

  const recorded = detail === undefined ? { totalMinor: 0, count: 0 } : recordedCost(detail);
  const hasRecorded = recorded.totalMinor !== 0;
  const [choice, setChoice] = useState<CostChoice | null | undefined>(undefined);
  const [whoPaid, setWhoPaid] = useState<WhoPaidDraft>({});
  const [takingParts, setTakingParts] = useState(false);
  // role-config: the store's own way to take parts, for those who may use it.
  const mayTakeParts = contributes("fields", "workOrder.stockParts", me?.enabledModules) && canIssueStock(me?.role);
  const effectiveChoice =
    choice === undefined ? defaultCostChoice(recorded, canRecordCost) : choice;

  const hasIssue = workOrder.issueId !== null;
  const formSchema = useMemo(
    () =>
      z.object({
        summary: z.string().max(500),
        // Never answered in advance: whether the truck is safe is the closer's word.
        problemFixed: hasIssue ? z.enum(["YES", "NO"]) : z.enum(["YES", "NO"]).optional(),
        lines: z.array(
          z.object({
            entryId: z.string(),
            categoryCode: z.string(),
            amountInput: z.string(),
            note: z.string().max(500),
            artifactIds: z.array(z.string()),
          }),
        ),
        odometer: recordMeterReadingPayload.shape.value.optional(),
      }),
    [hasIssue],
  );
  const form = useForm<CloseFormValues>({
    // An unfinished cost holds the button; the rest is said under its field.
    resolver: zodResolver(formSchema, {
      error: (issue) => t(issue.input === undefined ? "form.errors.required" : "form.errors.invalid"),
    }),
    defaultValues: {
      summary: "",
      problemFixed: undefined,
      lines: [newCostLine(askCategory ? "" : REPAIR_CATEGORY_CODE)],
    },
  });
  const lines = useFieldArray({ control: form.control, name: "lines", keyName: "key" });
  // The list arrived without the repair category: the first line has to ask.
  useEffect(() => {
    if (askCategory && form.getValues("lines.0.categoryCode") === REPAIR_CATEGORY_CODE) {
      form.setValue("lines.0.categoryCode", "");
    }
  }, [askCategory, form]);
  const values = form.watch();
  const cost = toCompletionCost(effectiveChoice, values.lines, economicDate);
  const anyUploading = Object.values(uploading).some(Boolean);
  const costMinor = values.lines.reduce((sum, line) => sum + (lineAmount(line) ?? 0), 0);
  const settlement = toSettlement(whoPaid);
  const ready =
    detail !== undefined && cost !== null && !anyUploading && (cost.costLines.length === 0 || settlement !== null);
  const costLines = cost?.costLines ?? [];
  // The first thing that keeps the button off, in words.
  const missing =
    detail === undefined
      ? undefined
      : anyUploading
        ? "upload"
        : effectiveChoice === null
          ? "answer"
          : values.lines.some((line) => effectiveChoice === "AMOUNT" && lineAmount(line) === null)
            ? "amount"
            : cost === null
              ? "category"
              : costLines.length === 0 || settlement !== null
                ? undefined
                : whoPaid.answer === undefined
                  ? "whoPaid"
                  : "cashGiven";
  // A stopped vehicle whose problem remains is not ready to go back.
  const goesBack = vehicle.offRoad && (!hasIssue || values.problemFixed === "YES");
  const next: NextStepAsk | undefined =
    detail === undefined || cost === null
      ? undefined
      : {
          after: "complete-work-order",
          assetId: workOrder.assetId,
          amountMinor: Math.max(0, costLines.reduce((sum, line) => sum + line.amountMinor, recorded.totalMinor)),
          ...(costLines.length === 0 ? {} : { costLineMinor: Math.max(...costLines.map((line) => line.amountMinor)) }),
          ...(goesBack ? { vehicleStops: true } : {}),
        };

  const money = (minor: number) => formatMoney(minor, { currency: "XAF", locale });
  const categoryLabel = (code: string) => {
    const category = categories.find((candidate) => candidate.code === code);
    return category === undefined ? code : localizedLabel(category);
  };

  async function onValid(formValues: CloseFormValues) {
    const completion = toCompletionCost(effectiveChoice, formValues.lines, economicDate);
    if (completion === null) return;
    const summary = formValues.summary.trim();
    const result = await submission.run(() => {
      intent.current ??= createCommandIntent<CompleteWorkOrderInput>(
        client,
        "complete-work-order",
        4,
      );
      return intent.current.submit(
        {
          workOrderId: workOrder.id,
          currency: "XAF",
          costOutcome: completion.costOutcome,
          costLines: completion.costLines,
          ...(completion.costLines.length === 0 || settlement === null ? {} : { settlement }),
          // A garage still owed is named in the settlement itself.
          ...(completion.costLines.length === 0 || settlement?.paidBy === "NOT_PAID" || whoPaid.supplier === undefined
            ? {}
            : { supplierId: whoPaid.supplier.id }),
          ...(summary === "" ? {} : { summary }),
          ...(hasIssue ? { resolveLinkedIssue: formValues.problemFixed === "YES" } : {}),
        },
        {
          expectedVersion: workOrder.rowVersion,
          ...(completion.sourceArtifactIds.length === 0
            ? {}
            : { sourceArtifactIds: completion.sourceArtifactIds }),
        },
      );
    });
    if (!result.ok) return;
    const reading = await vehicle.sendReading(workOrder.assetId, formValues.odometer);
    const costWaits = (result.outcome.children ?? []).some((child) => child.status === "SUBMITTED");
    const waits = costWaits || result.outcome.recordStatus === "COMPLETION_SUBMITTED";
    // Nothing is owed until the cost is accepted, and the message already says it waits.
    const left = waits || completion.costLines.length === 0 ? null : leftWithYou(whoPaid, costMinor);
    const stays = await announce({
      namespace: "maintenance",
      message:
        result.outcome.recordStatus === "COMPLETION_SUBMITTED"
          ? "workOrderClosedToApprove"
          : costWaits
            ? "workOrderClosedCostToApprove"
            : "workOrderClosed",
      outcome: { ...result.outcome, warnings: [...result.outcome.warnings, ...reading.warnings] },
      extraLines: [
        ...(left === null ? [] : [t(`finance.owed.toYou.${left.kind}`, { amount: money(left.amountMinor) })]),
        ...reading.extraLines,
      ],
      next,
    });
    await invalidate();
    host.onDone?.();
    if (!stays) host.onDismiss();
  }

  const choose = (next: CostChoice) => setChoice(next);
  const choiceButton = (value: CostChoice, label: string) => (
    <Button
      key={value}
      type="button"
      variant="outline"
      aria-pressed={effectiveChoice === value}
      className={cn(
        "justify-start whitespace-normal text-left",
        effectiveChoice === value && "border-foreground bg-muted",
      )}
      onClick={() => choose(value)}
    >
      {label}
    </Button>
  );

  const amountSection = (
    <div className="flex flex-col gap-4">
      {lines.fields.map((field, index) => {
        const first = index === 0;
        const line = values.lines[index];
        return (
          <div
            key={field.key}
            className={cn("flex flex-col gap-3", !first && "border-t pt-4")}
            data-testid="cost-line"
          >
            {(!first || askCategory) && (
              <FormField
                control={form.control}
                name={`lines.${index}.categoryCode`}
                render={({ field: categoryField }) => (
                  <FormItem>
                    <FormLabel>{t("maintenance.close.category")}</FormLabel>
                    <Select
                      value={categoryField.value || null}
                      onValueChange={(value) => categoryField.onChange(value ?? "")}
                    >
                      <FormControl>
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder={t("maintenance.fields.choose")} />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {categories.map((category) => (
                          <SelectItem key={category.code} value={category.code}>
                            {localizedLabel(category)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FormItem>
                )}
              />
            )}
            <FormField
              control={form.control}
              name={`lines.${index}.amountInput`}
              render={({ field: amountField }) => (
                <FormItem>
                  <FormLabel>
                    {first
                      ? hasRecorded
                        ? t("maintenance.close.amountToAdd")
                        : t("maintenance.close.amountQuestion")
                      : t("maintenance.close.lineAmount")}
                  </FormLabel>
                  <FormControl>
                    <MoneyInput
                      name={amountField.name}
                      ref={amountField.ref}
                      value={amountField.value}
                      onValueChange={amountField.onChange}
                      onBlur={amountField.onBlur}
                    />
                  </FormControl>
                  {first && (
                    <FormDescription>
                      {[
                        detail?.expectedCostMinor != null && detail.expectedCostMinor > 0
                          ? t("maintenance.close.expectedHint", {
                              amount: money(detail.expectedCostMinor),
                            })
                          : null,
                        askCategory
                          ? null
                          : t("maintenance.close.prefilled", {
                              category: categoryLabel(line?.categoryCode ?? REPAIR_CATEGORY_CODE),
                              date: formatDate(economicDate, locale),
                            }),
                      ]
                        .filter((part) => part !== null)
                        .join(" · ")}
                    </FormDescription>
                  )}
                </FormItem>
              )}
            />
            {!first && (
              <FormField
                control={form.control}
                name={`lines.${index}.note`}
                render={({ field: noteField }) => (
                  <FormItem>
                    <FormLabel>{t("maintenance.close.lineNote")}</FormLabel>
                    <FormControl>
                      <Input
                        maxLength={500}
                        placeholder={t("maintenance.close.lineNotePlaceholder")}
                        {...noteField}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />
            )}
            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium">{t("maintenance.close.receipt")}</span>
              <FileUpload
                camera
                accept="image/*"
                onChange={(ids) =>
                  form.setValue(`lines.${index}.artifactIds`, ids, { shouldDirty: true })
                }
                onUploadingChange={(busy) =>
                  setUploading((current) => ({ ...current, [field.entryId]: busy }))
                }
              />
            </div>
            {!first && (
              <Button
                type="button"
                variant="ghost"
                className="self-start"
                onClick={() => {
                  setUploading((current) => ({ ...current, [field.entryId]: false }));
                  lines.remove(index);
                }}
              >
                {t("maintenance.close.removeLine")}
              </Button>
            )}
          </div>
        );
      })}
      <Button
        type="button"
        variant="ghost"
        className="self-start"
        onClick={() => lines.append(newCostLine(askCategory ? "" : REPAIR_CATEGORY_CODE))}
      >
        <Plus aria-hidden />
        {t("maintenance.close.addLine")}
      </Button>
      <WhoPaidQuestion
        value={whoPaid}
        onChange={setWhoPaid}
        costMinor={costMinor}
        asksPaidGarage
        onStore={mayTakeParts && detail !== undefined ? () => setTakingParts(true) : undefined}
        client={client}
      />
    </div>
  );

  return (
    <Form {...form}>
      <CommandForm
        {...chrome}
        title={label("complete-work-order")}
        description={detail === undefined ? undefined : aboutText({ asset: detail.asset, workOrder: detail })}
        width="line-items"
        next={
          missing === undefined ? (
            <NextStepLine ask={next} />
          ) : (
            <p role="status" className="shrink-0 border-t bg-muted/50 px-4 py-2.5 text-[13px]">
              {t(`maintenance.close.missing.${missing}`)}
            </p>
          )
        }
        done={done}
        error={submission.error}
        command="complete-work-order"
        changed={choice !== undefined || whoPaid.answer !== undefined || Object.keys(form.formState.dirtyFields).length > 0}
        ready={ready}
        submitting={submission.submitting}
        onSubmit={() => void form.handleSubmit(onValid)()}
      >
        {hasIssue && (
          <ChoiceField
            name="problemFixed"
            label={t("maintenance.close.problemFixed")}
            options={[
              { value: "YES", label: t("maintenance.report.yes") },
              { value: "NO", label: t("maintenance.report.no") },
            ]}
          />
        )}
        {goesBack && (
          <OpenOrdersNote assetId={workOrder.assetId} except={workOrder.id} message="maintenance.close.stillOpen" />
        )}

        {detail === undefined ? (
          <p className="text-sm text-muted-foreground" role="status">
            {detailQuery.isError ? t("maintenance.close.costsFailed") : t("maintenance.close.loading")}
          </p>
        ) : hasRecorded ? (
          <section className="flex flex-col gap-3" aria-label={t("maintenance.close.costSection")}>
            <p className="text-sm">
              {t("maintenance.close.recorded", {
                amount: money(recorded.totalMinor),
                count: recorded.count,
              })}
            </p>
            <div
              role="group"
              aria-label={t("maintenance.close.anythingElse")}
              className="flex flex-col gap-2"
            >
              <span className="text-sm font-medium">{t("maintenance.close.anythingElse")}</span>
              {choiceButton("NOTHING_MORE", t("maintenance.close.nothingMore"))}
              {canRecordCost && choiceButton("AMOUNT", t("maintenance.close.addMore"))}
              {choiceButton("INVOICE_PENDING", t("maintenance.close.invoicePending"))}
            </div>
            {effectiveChoice === "AMOUNT" && amountSection}
          </section>
        ) : (
          <section className="flex flex-col gap-3" aria-label={t("maintenance.close.costSection")}>
            {canRecordCost && effectiveChoice === "AMOUNT" && amountSection}
            {canRecordCost && effectiveChoice !== "AMOUNT" && (
              <div className="flex flex-col gap-1">
                <p className="text-sm">
                  {effectiveChoice === "NO_COST"
                    ? t("maintenance.close.noCostChosen")
                    : t("maintenance.close.invoicePendingChosen")}
                </p>
                <Button
                  type="button"
                  variant="link"
                  className="self-start px-0"
                  onClick={() => choose("AMOUNT")}
                >
                  {t("maintenance.close.enterAmount")}
                </Button>
              </div>
            )}
            <div
              role="group"
              aria-label={t("maintenance.close.alternatives")}
              className="flex flex-col gap-2"
            >
              {!canRecordCost && (
                <span className="text-sm font-medium">{t("maintenance.close.costQuestion")}</span>
              )}
              {choiceButton("NO_COST", t("maintenance.close.noCost"))}
              {choiceButton("INVOICE_PENDING", t("maintenance.close.invoicePending"))}
            </div>
          </section>
        )}

        {/* A dialog puts the cursor in its first field: not in an optional one while the cost still loads. */}
        {detail !== undefined && (
          <FormField
            control={form.control}
            name="summary"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("maintenance.fields.summary")}</FormLabel>
                <FormControl>
                  <Textarea maxLength={500} {...field} />
                </FormControl>
                {field.value.trim() === "" && <FormDescription>{t("maintenance.close.summaryHint")}</FormDescription>}
              </FormItem>
            )}
          />
        )}

        {detail !== undefined && vehicle.withReading && (
          <FormOptional>
            <ReadingField
              name="odometer"
              label={t("form.group.odometer")}
              readingType="ODOMETER"
              last={vehicle.lastOdometer}
            />
          </FormOptional>
        )}
      </CommandForm>
      {takingParts && detail !== undefined && (
        <IssuePartsForm
          surface="dialog"
          target={{
            kind: "work-order",
            workOrderId: workOrder.id,
            label: t("stock.issue.workOrderTarget", {
              number: recordNumberText(t, "work_order", workOrder.number),
              vehicle: detail.asset.assetCode,
            }),
            branchCode: detail.branch.code,
          }}
          client={host.client}
          onDone={() => {
            setChoice(undefined);
            void invalidate();
          }}
          onDismiss={() => setTakingParts(false)}
        />
      )}
    </Form>
  );
}

export function CancelWorkOrderForm({
  workOrder,
  ...host
}: MaintenanceFormHost & { workOrder: WorkOrderRef }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const { commit, finish, chrome } = useMaintenanceChrome(host);
  const submission = useCommandSubmission();
  const client = host.client ?? commandClient;
  const [reason, setReason] = useState("");
  const intent = useRef<CommandIntent<CancelWorkOrderPayload> | undefined>(undefined);

  // A cancellation with no motive leaves the audit trail unable to answer why
  // the job never happened, which is the only question it will be asked.
  const trimmedReason = reason.trim();
  const ready = trimmedReason !== "";

  async function submit() {
    if (!ready) return;
    const result = await submission.run(() => {
      intent.current ??= createCommandIntent<CancelWorkOrderPayload>(
        client,
        "cancel-work-order",
        1,
      );
      return intent.current.submit(
        { workOrderId: workOrder.id, reason: trimmedReason },
        { expectedVersion: workOrder.rowVersion },
      );
    });
    if (!result.ok) return;
    await commit("workOrderCancelled", result.outcome.warnings);
    finish();
  }

  return (
    <CommandForm
      {...chrome}
      title={label("cancel-work-order")}
      description={t("maintenance.actions.cancelWorkOrderHint")}
      error={submission.error}
      command="cancel-work-order"
      tone="destructive"
      ready={ready}
      submitting={submission.submitting}
      onSubmit={() => void submit()}
    >
      <ReasonField
        id="work-order-cancel-reason"
        label={t("maintenance.fields.reason")}
        value={reason}
        onChange={setReason}
      />
    </CommandForm>
  );
}

interface DecisionSpec {
  command: CommandName;
  text: "note" | "reason";
  successKey: string;
  hint: string;
}

/**
 * One decision on one record. An approval or a resolution may carry a note; a
 * refusal or a dismissal must say why, because the trail is the only place the
 * motive survives.
 */
function DecisionForm({
  spec,
  subject,
  expectedVersion,
  context,
  next,
  ...host
}: MaintenanceFormHost & {
  spec: DecisionSpec;
  subject: DecisionPayload;
  expectedVersion: number;
  /** What the decision is about, when the form was not opened from its record. */
  context?: string | undefined;
  /** Who works on it once it is decided; without one the decision ends the matter. */
  next?: NextStepAsk | undefined;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const { invalidate, chrome } = useMaintenanceChrome(host);
  const { done, announce } = useAnnounce();
  const submission = useCommandSubmission();
  const client = host.client ?? commandClient;
  const [value, setValue] = useState("");
  const intent = useRef<CommandIntent<DecisionPayload> | undefined>(undefined);

  const trimmed = value.trim();
  const ready = spec.text === "note" || trimmed !== "";

  async function submit() {
    if (!ready) return;
    const result = await submission.run(() => {
      intent.current ??= createCommandIntent<DecisionPayload>(client, spec.command, 1);
      return intent.current.submit(
        { ...subject, ...(trimmed === "" ? {} : { [spec.text]: trimmed }) },
        { expectedVersion },
      );
    });
    if (!result.ok) return;
    const stays = await announce({
      namespace: "maintenance",
      message: spec.successKey,
      outcome: result.outcome,
      next,
    });
    await invalidate();
    host.onDone?.();
    if (!stays) host.onDismiss();
  }

  return (
    <CommandForm
      {...chrome}
      title={label(spec.command)}
      description={t(spec.hint)}
      done={done}
      next={<NextStepLine ask={next} />}
      error={submission.error}
      command={spec.command}
      // A reason is asked only of the refusals: they are the destructive ones.
      tone={spec.text === "reason" ? "destructive" : "default"}
      ready={ready}
      submitting={submission.submitting}
      onSubmit={() => void submit()}
    >
      {context !== undefined && (
        <p className="text-sm text-muted-foreground">{context}</p>
      )}

      {spec.text === "reason" ? (
        <ReasonField
          id="decision-text"
          label={t("maintenance.fields.reason")}
          value={value}
          onChange={setValue}
        />
      ) : (
        <div className="flex flex-col gap-2">
          <Label htmlFor="decision-text">{t("maintenance.fields.note")}</Label>
          <Textarea
            id="decision-text"
            maxLength={500}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </div>
      )}
    </CommandForm>
  );
}

/**
 * The four work-order decisions share a shape but never a command name: the
 * audit trail keeps authorizing the spend apart from accepting what it cost,
 * and each refusal apart from its approval.
 */
const WORK_ORDER_DECISIONS: Record<PlainWorkOrderDecision, DecisionSpec> = {
  approve: {
    command: "approve-work-order",
    text: "note",
    successKey: "workOrderApproved",
    hint: "maintenance.actions.approveHint",
  },
  reject: {
    command: "reject-work-order",
    text: "reason",
    successKey: "workOrderRejected",
    hint: "maintenance.actions.rejectHint",
  },
  "approve-completion": {
    command: "approve-work-order-closure",
    text: "note",
    successKey: "completionApproved",
    hint: "maintenance.actions.approveCompletionHint",
  },
};

const ISSUE_DECISIONS: Record<IssueDecision, DecisionSpec> = {
  resolve: {
    command: "resolve-issue",
    text: "note",
    successKey: "issueResolved",
    hint: "maintenance.actions.resolveIssueHint",
  },
  dismiss: {
    command: "dismiss-issue",
    text: "reason",
    successKey: "issueDismissed",
    hint: "maintenance.actions.dismissIssueHint",
  },
};

export function WorkOrderDecisionForm({
  decision,
  ...props
}: MaintenanceFormHost & { workOrder: WorkOrderRef; decision: WorkOrderDecision }) {
  return decision === "reject-completion" ? (
    <NotRepairedForm refusal {...props} />
  ) : (
    <PlainWorkOrderDecisionForm decision={decision} {...props} />
  );
}

function PlainWorkOrderDecisionForm({
  workOrder,
  decision,
  ...host
}: MaintenanceFormHost & { workOrder: WorkOrderRef; decision: PlainWorkOrderDecision }) {
  const { t, i18n } = useTranslation();
  const vehicle = useWorkshopVehicle(workOrder.assetId, host.client ?? commandClient);
  const order = useWorkOrder(workOrder.id).data;
  const repairedBy = order?.completedBy?.principalId ?? undefined;
  const cost = decision === "approve" ? order?.expectedCostMinor : order?.actualCostMinor;
  // The amount being agreed to is read where the button is, not remembered from the record behind.
  const context =
    order === undefined || cost == null
      ? undefined
      : t(decision === "approve" ? "maintenance.actions.expectedCostOf" : "maintenance.actions.actualCostOf", {
          vehicle: order.asset.assetCode,
          repair: order.description,
          cost: formatMoney(cost, { currency: order.currency, locale: i18n.language }),
        });
  const next: Record<PlainWorkOrderDecision, NextStepAsk | undefined> = {
    approve: { after: "approve-work-order", assetId: workOrder.assetId },
    reject: undefined,
    "approve-completion": {
      after: "approve-work-order-closure",
      assetId: workOrder.assetId,
      vehicleStops: vehicle.offRoad,
      makerId: repairedBy,
    },
  };
  return (
    <DecisionForm
      {...host}
      spec={WORK_ORDER_DECISIONS[decision]}
      subject={{ workOrderId: workOrder.id }}
      expectedVersion={workOrder.rowVersion}
      context={decision === "approve" || decision === "approve-completion" ? context : undefined}
      next={next[decision]}
    />
  );
}

export function IssueDecisionForm({
  issue,
  decision,
  ...host
}: MaintenanceFormHost & { issue: IssueRef; decision: IssueDecision }) {
  return (
    <DecisionForm
      {...host}
      spec={ISSUE_DECISIONS[decision]}
      subject={{ issueId: issue.id }}
      expectedVersion={issue.rowVersion}
      context={issue.description}
    />
  );
}

/**
 * Adds the safety-critical mark to an open problem, or takes it off (#96).
 * Adding it grounds the vehicle, so the form says so; taking it off needs a
 * reason and never releases the vehicle.
 */
export function IssueSeverityForm({
  issue,
  raise,
  ...host
}: MaintenanceFormHost & { issue: IssueRef; raise: boolean }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const { commit, finish, chrome } = useMaintenanceChrome(host);
  const submission = useCommandSubmission();
  const client = host.client ?? commandClient;
  const [reason, setReason] = useState("");
  const intent = useRef<CommandIntent<ChangeIssueSeverityPayload> | undefined>(undefined);
  const ref = raise
    ? ("change-issue-severity" as const)
    : ({ command: "change-issue-severity", intent: "lower" } as const);

  const trimmed = reason.trim();
  const ready = raise || trimmed !== "";

  async function submit() {
    if (!ready) return;
    const payload: ChangeIssueSeverityPayload = raise
      ? { issueId: issue.id, safetyCritical: true }
      : { issueId: issue.id, safetyCritical: false, reason: trimmed };
    const result = await submission.run(() => {
      intent.current ??= createCommandIntent<ChangeIssueSeverityPayload>(
        client,
        "change-issue-severity",
        1,
      );
      return intent.current.submit(payload, { expectedVersion: issue.rowVersion });
    });
    if (!result.ok) return;
    await commit(raise ? "severityRaised" : "severityLowered", result.outcome.warnings);
    finish();
  }

  return (
    <CommandForm
      {...chrome}
      title={label(ref)}
      description={t(raise ? "maintenance.actions.raiseSeverityHint" : "maintenance.actions.lowerSeverityHint")}
      error={submission.error}
      command={ref}
      tone={raise ? "default" : "destructive"}
      ready={ready}
      submitting={submission.submitting}
      onSubmit={() => void submit()}
    >
      <p className="text-sm text-muted-foreground">{issue.description}</p>
      {!raise && (
        <ReasonField
          id="issue-severity-reason"
          label={t("maintenance.fields.reason")}
          value={reason}
          onChange={setReason}
        />
      )}
    </CommandForm>
  );
}

/**
 * What a return to service stands on. Normally the completed work order that
 * answered the grounding signalement; failing that, the signalement itself once
 * it was resolved or dismissed, with a reason saying why no repair was needed.
 */
export type ReleaseSubject =
  | { kind: "work-order"; workOrder: WorkOrderRef }
  | { kind: "override"; assetId: string; issue: IssueRef };

/** Said before the vehicle leaves, never a reason to block it. */
function ExpiredPapers({ assetId }: { assetId: string }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  const items = useAssetAttention(assetId).data?.items ?? [];
  return items.map(({ code, subject, params }) =>
    code !== "DOCUMENT_EXPIRED" || params.expiresAt === undefined ? null : (
      <Note key={subject.id} tone="warning">
        {t("maintenance.actions.releaseExpired", {
          document: localizedLabel(
            { labelFr: params.documentTypeLabelFr ?? null, labelEn: params.documentTypeLabelEn ?? null },
            locale,
          ),
          date: formatDate(params.expiresAt, locale),
        })}
      </Note>
    ),
  );
}

export function ReleaseForm({
  subject,
  ...host
}: MaintenanceFormHost & { subject: ReleaseSubject }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const { commit, finish, chrome } = useMaintenanceChrome(host);
  const submission = useCommandSubmission();
  const client = host.client ?? commandClient;
  const [note, setNote] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const intent = useRef<CommandIntent<ReleaseAssetPayload> | undefined>(undefined);

  const trimmedNote = note.trim();
  const trimmedReason = overrideReason.trim();
  const ready = subject.kind === "work-order" || trimmedReason !== "";

  async function submit() {
    if (!ready) return;
    // The version quoted is the record the release stands on: the work order,
    // or on the override path the grounding signalement (the server checks
    // the same row).
    const payload: ReleaseAssetPayload =
      subject.kind === "work-order"
        ? { assetId: subject.workOrder.assetId, workOrderId: subject.workOrder.id }
        : { assetId: subject.assetId, overrideReason: trimmedReason };
    const expectedVersion =
      subject.kind === "work-order" ? subject.workOrder.rowVersion : subject.issue.rowVersion;

    const result = await submission.run(() => {
      intent.current ??= createCommandIntent<ReleaseAssetPayload>(
        client,
        "release-asset-to-service",
        1,
      );
      return intent.current.submit(
        { ...payload, ...(trimmedNote === "" ? {} : { note: trimmedNote }) },
        { expectedVersion },
      );
    });
    if (!result.ok) return;
    await commit("assetReleased", result.outcome.warnings);
    finish();
  }

  return (
    <CommandForm
      {...chrome}
      title={label("release-asset-to-service")}
      description={t("maintenance.actions.releaseHint")}
      error={submission.error}
      command="release-asset-to-service"
      ready={ready}
      submitting={submission.submitting}
      onSubmit={() => void submit()}
    >
      <p className="text-sm text-muted-foreground">
        {subject.kind === "work-order"
          ? t("maintenance.actions.releaseSubject", {
              reference: recordNumberText(t, "work_order", subject.workOrder.number),
            })
          : subject.issue.description}
      </p>
      <ExpiredPapers assetId={subject.kind === "work-order" ? subject.workOrder.assetId : subject.assetId} />

      {subject.kind === "override" && (
        <div className="flex flex-col gap-2">
          <Label htmlFor="release-override-reason">
            {t("maintenance.fields.overrideReason")}
          </Label>
          <Textarea
            id="release-override-reason"
            maxLength={500}
            value={overrideReason}
            onChange={(event) => setOverrideReason(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t("maintenance.fields.overrideReasonHint")}
          </p>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <Label htmlFor="work-order-release-note">{t("maintenance.fields.note")}</Label>
        <Textarea
          id="work-order-release-note"
          maxLength={500}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </div>
    </CommandForm>
  );
}

interface DialogHost {
  client?: CommandClient;
  onDismiss: () => void;
}

export function ReportIssueDialog(props: DialogHost) {
  return <ReportIssueForm surface="dialog" {...props} />;
}

export function CreateWorkOrderDialog(props: DialogHost & { issue?: IssueListItem | undefined }) {
  return <CreateWorkOrderForm surface="dialog" {...props} />;
}

export function CompleteWorkOrderDialog(props: DialogHost & { workOrder: WorkOrderRef }) {
  return <CompleteWorkOrderForm surface="dialog" {...props} />;
}

export function CancelWorkOrderDialog(props: DialogHost & { workOrder: WorkOrderRef }) {
  return <CancelWorkOrderForm surface="dialog" {...props} />;
}

export function WorkOrderDecisionDialog(
  props: DialogHost & { workOrder: WorkOrderRef; decision: WorkOrderDecision },
) {
  return <WorkOrderDecisionForm surface="dialog" {...props} />;
}

export function NotRepairedDialog(props: DialogHost & { workOrder: WorkOrderRef }) {
  return <NotRepairedForm surface="dialog" refusal={false} {...props} />;
}

export function IssueDecisionDialog(
  props: DialogHost & { issue: IssueListItem; decision: IssueDecision },
) {
  return <IssueDecisionForm surface="dialog" {...props} />;
}

export function IssueSeverityDialog(
  props: DialogHost & { issue: IssueListItem; raise: boolean },
) {
  return <IssueSeverityForm surface="dialog" {...props} />;
}

export function ReleaseAssetDialog(props: DialogHost & { subject: ReleaseSubject }) {
  return <ReleaseForm surface="dialog" {...props} />;
}
