import { useState } from "react";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { Download, FileUp, MoreHorizontal, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ImportResponse } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { sessionStore } from "@/auth/store.js";
import { commandClient, type CommandClient } from "@/commands/instance.js";
import { useCommandLabel } from "@/commands/labels.js";
import { CommandForm } from "@/components/command-form.js";
import { ModulePage, type ModulePageTab } from "@/components/module-page.js";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { PermissionDenied } from "@/components/permission-denied.js";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useRecordCrumb } from "@/shell/record-crumb.js";
import { canManageCompanySettings } from "@/settings/permissions.js";
import { CheckStep } from "./CheckStep.js";
import { ColumnsStep } from "./ColumnsStep.js";
import { QuestionsStep } from "./QuestionsStep.js";
import { RowsStep } from "./RowsStep.js";
import { RunResult } from "./RunResult.js";
import { leftToDo, nextStep, stepsOf, type Drafts, type StepProps } from "./steps.js";
import type { ImportStep } from "./stepNames.js";
import { fetchImportFile, useImport } from "./useImports.js";
import { useImportWrite, type ImportWrite } from "./useImportWrite.js";
import { useImportWords } from "./words.js";

/** One import, from its columns to its result. The address says which step is open. */
export function ImportScreen({ client = commandClient }: { client?: CommandClient } = {}) {
  const { t } = useTranslation();
  const me = useMeContext();
  if (me === undefined) return null;
  // role-config: Direction and Administrateur import, the same list the server checks.
  if (!canManageCompanySettings(me.role)) {
    return <PermissionDenied title={t("imports.title")} icon={<FileUp className="size-7" aria-hidden />} code="ROLE_FORBIDDEN" />;
  }
  return <LoadedImport client={client} />;
}

function LoadedImport({ client }: { client: CommandClient }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { importId } = useParams({ from: "/app/more/import/$importId" });
  const query = useImport(importId);
  if (query.data !== undefined) return <OpenImport key={query.data.id} record={query.data} client={client} />;
  return (
    <PageContainer>
      <PageHeader title={t("imports.title")} />
      <div className="mt-6">
        {query.isPending ? (
          <LoadingState label={t("imports.loading")} />
        ) : query.error.message === "IMPORTS_404" ? (
          <EmptyState
            icon={<FileUp className="size-7" aria-hidden />}
            message={t("imports.gone")}
            action={{ label: t("imports.back"), onClick: () => void navigate({ to: "/more/import" }) }}
          />
        ) : (
          <ErrorState message={t("imports.openFailed")} retryLabel={t("imports.retry")} onRetry={() => void query.refetch()} />
        )}
      </div>
    </PageContainer>
  );
}

function OpenImport({ record, client }: { record: ImportResponse; client: CommandClient }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const search = useSearch({ from: "/app/more/import/$importId" });
  useRecordCrumb(record.fileName);
  const words = useImportWords(record.kind, record.fields);
  const write = useImportWrite(client, record);
  // Worked out once: fixing the last row must not move the page on under the person's hands.
  const [first] = useState(() => nextStep(record));
  const [drafts, setDrafts] = useState<Drafts>({ columns: {}, answers: {} });
  const steps = stepsOf(record);
  const asked = search.step ?? first;
  const step = steps.includes(asked) ? asked : (steps[0] ?? "result");
  const left = leftToDo(record, drafts);
  const path = `/more/import/${record.id}`;

  const go = (next: ImportStep) => {
    write.clearError();
    window.scrollTo({ top: 0 });
    void navigate({ to: "/more/import/$importId", params: { importId: record.id }, search: { step: next } });
  };
  const after = (done: ImportStep) => (fresh: ImportResponse) => {
    const following = stepsOf(fresh);
    go(done === "check" ? "result" : (following[following.indexOf(done) + 1] ?? "check"));
  };
  const props = (done: ImportStep): StepProps => ({ record, words, write, onNext: after(done) });

  const tabs = steps.map<ModulePageTab<ImportStep>>((key) => ({
    key,
    label: t(`imports.steps.${key}`),
    to: path,
    search: { step: key },
    count: left[key],
  }));

  return (
    <ModulePage
      title={
        <>
          {t(`imports.kinds.${record.kind}.heading`)}
          <span className="block truncate text-sm font-normal text-muted-foreground"> {record.fileName}</span>
        </>
      }
      action={<ImportMenu record={record} write={write} />}
      tabs={tabs}
      active={step}
      tabsLabel={t("imports.steps.label")}
    >
      {step === "columns" && <ColumnsStep {...props("columns")} drafts={drafts} onDrafts={setDrafts} />}
      {step === "questions" && <QuestionsStep {...props("questions")} drafts={drafts} onDrafts={setDrafts} />}
      {step === "rows" && <RowsStep {...props("rows")} />}
      {step === "check" && <CheckStep {...props("check")} />}
      {step === "result" && <RunResult record={record} words={words} />}
    </ModulePage>
  );
}

function ImportMenu({ record, write }: { record: ImportResponse; write: ImportWrite }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const navigate = useNavigate();
  const [discarding, setDiscarding] = useState(false);

  async function download() {
    const token = sessionStore.getToken();
    if (token === undefined) return;
    const file = await fetchImportFile(token, record.id).catch(() => undefined);
    if (file !== undefined) window.location.assign(file.url);
  }

  async function discard() {
    const fresh = await write.submit("discard-import", { importId: record.id });
    if (fresh !== undefined) void navigate({ to: "/more/import" });
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="outline" size="icon" aria-label={t("imports.more")} />}>
          <MoreHorizontal className="size-4" aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto">
          <DropdownMenuItem onClick={() => void download()}>
            <Download className="size-4" aria-hidden />
            {t("imports.originalFile")}
          </DropdownMenuItem>
          {record.status === "DRAFT" && (
            <DropdownMenuItem variant="destructive" onClick={() => setDiscarding(true)}>
              <Trash2 className="size-4" aria-hidden />
              {label("discard-import")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {discarding && (
        <CommandForm
          surface="dialog"
          width="decision"
          tone="destructive"
          command="discard-import"
          title={label("discard-import")}
          error={write.error}
          ready
          submitting={write.busy}
          onSubmit={() => void discard()}
          onDismiss={() => {
            write.clearError();
            setDiscarding(false);
          }}
        >
          <p className="text-sm">{t("imports.discardConfirm")}</p>
        </CommandForm>
      )}
    </>
  );
}
