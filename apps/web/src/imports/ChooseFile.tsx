import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { FileSpreadsheet, Upload } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ImportKindCode, StartImportPayload } from "@routiq/contracts";
import { uploadArtifact } from "@/artifacts/upload.js";
import { sessionStore, useActiveSession } from "@/auth/store.js";
import type { CommandClient } from "@/commands/instance.js";
import { createCommandIntent } from "@/commands/intent.js";
import { errorMessage } from "@/lib/error-message.js";
import { cn } from "@/lib/utils";
import { importsKey } from "./useImports.js";

/** The refusals another try can get past; the rest need another file. */
const RETRYABLE: ReadonlySet<string> = new Set(["NETWORK_ERROR", "STORAGE_FAILED"]);

interface Attempt {
  importId: string;
  artifactId: string;
  file: File;
  uploaded: boolean;
  error?: { code: string; importId?: string };
}

/** Sends one file and has the server read it. A try again after a lost connection keeps the same ids. */
export function ChooseFile({
  kind,
  client,
  onRead,
  uploadImpl = uploadArtifact,
}: {
  kind: ImportKindCode;
  client: CommandClient;
  onRead: (importId: string) => void;
  uploadImpl?: typeof uploadArtifact;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const slug = useActiveSession()?.workspaceSlug;
  const input = useRef<HTMLInputElement>(null);
  const [start] = useState(() => createCommandIntent<StartImportPayload>(client, "start-import", 1));
  const [attempt, setAttempt] = useState<Attempt>();
  const [dragging, setDragging] = useState(false);
  const reading = attempt !== undefined && attempt.error === undefined;

  async function send(next: Attempt) {
    let current: Attempt = { importId: next.importId, artifactId: next.artifactId, file: next.file, uploaded: next.uploaded };
    setAttempt(current);
    const token = sessionStore.getToken();
    if (token === undefined) {
      setAttempt({ ...current, error: { code: "AUTH_REQUIRED" } });
      return;
    }
    if (!current.uploaded) {
      const upload = await uploadImpl(current.artifactId, current.file, current.file.name, token, fetch, "IMPORT").catch(
        () => ({ ok: false, code: "NETWORK_ERROR" }) as const,
      );
      if (!upload.ok) {
        setAttempt({ ...current, error: { code: upload.code } });
        return;
      }
      current = { ...current, uploaded: true };
    }
    const result = await start.submit(
      { importId: current.importId, artifactId: current.artifactId, kind },
      { sourceArtifactIds: [current.artifactId] },
    );
    if (!result.ok) {
      const used = result.metadata?.["importId"];
      setAttempt({ ...current, error: { code: result.code, ...(typeof used === "string" ? { importId: used } : {}) } });
      return;
    }
    await queryClient.invalidateQueries({ queryKey: importsKey(slug) });
    onRead(current.importId);
  }

  function choose(files: FileList | null) {
    const file = files?.[0];
    if (file === undefined || reading) return;
    void send({ importId: crypto.randomUUID(), artifactId: crypto.randomUUID(), file, uploaded: false });
  }

  return (
    <div className="flex flex-col gap-2">
      <input
        ref={input}
        type="file"
        accept=".xlsx,.xls,.csv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        className="sr-only"
        tabIndex={-1}
        aria-label={t("imports.file.drop")}
        onChange={(event) => {
          choose(event.currentTarget.files);
          event.currentTarget.value = "";
        }}
      />
      <button
        type="button"
        disabled={reading}
        className={cn(
          "group flex min-h-40 w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-6 text-center transition-colors disabled:opacity-60",
          dragging
            ? "border-primary bg-primary/10 text-primary"
            : "border-border bg-muted/30 text-muted-foreground hover:border-primary/60 hover:bg-primary/[0.04]",
        )}
        onClick={() => input.current?.click()}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          choose(event.dataTransfer.files);
        }}
      >
        <span className="grid size-9 place-items-center rounded-full bg-primary/10 text-primary">
          <Upload className="size-4" aria-hidden />
        </span>
        <span className="text-sm font-medium text-foreground">{t("imports.file.drop")}</span>
        <span className="max-w-md text-sm">{t("imports.file.formats")}</span>
        <span className="max-w-md text-sm">{t("imports.file.nothingSaved")}</span>
      </button>

      {attempt !== undefined && (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="flex min-h-11 items-center gap-3 p-3 text-sm">
            <FileSpreadsheet className="size-5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate font-medium">{attempt.file.name}</span>
            {reading && <span className="text-muted-foreground">{t("imports.file.reading")}</span>}
          </div>
          {reading && (
            <div role="progressbar" aria-label={t("imports.file.reading")} className="h-1 overflow-hidden bg-primary/15">
              <div className="file-upload-indeterminate h-full w-2/5 bg-primary" />
            </div>
          )}
          {attempt.error !== undefined && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-destructive/20 bg-destructive/[0.06] px-3 py-2 text-sm text-destructive"
            >
              <span className="min-w-0 flex-1 basis-60">{errorMessage(i18n, attempt.error.code)}</span>
              {RETRYABLE.has(attempt.error.code) && (
                <button type="button" className="min-h-11 font-medium underline underline-offset-4" onClick={() => void send(attempt)}>
                  {t("imports.retry")}
                </button>
              )}
              {attempt.error.importId !== undefined && (
                <Link
                  to="/more/import/$importId"
                  params={{ importId: attempt.error.importId }}
                  className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
                >
                  {t("imports.file.openExisting")}
                </Link>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
