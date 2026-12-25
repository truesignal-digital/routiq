import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ImageUp } from "lucide-react";
import { z } from "zod";
import {
  COMPANY_LOGO_MAX_BYTES,
  COMPANY_LOGO_MIME_TYPES,
  COMPANY_LOGO_PURPOSE,
  type SetCompanyLogoPayload,
} from "@routiq/contracts";
import { uploadArtifact } from "@/artifacts/upload.js";
import { sessionStore } from "@/auth/store.js";
import { commandClient } from "@/commands/instance.js";
import { createCommandIntent } from "@/commands/intent.js";
import { useCommandLabel } from "@/commands/labels.js";
import { dataUrl } from "@/components/brand/company-logo";
import { FieldFrame, useKitField, type KitFieldProps } from "@/components/form/field.js";
import { FormLayout, kitField } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { cn } from "@/lib/utils";
import { useCompanyConflict, type CompanyFormProps } from "./CompanyDetailsForms.js";
import { useRefreshCompanySettings } from "./useCompanySettings.js";

const ACCEPTED: readonly string[] = COMPANY_LOGO_MIME_TYPES;

/** What the server will refuse, said before the upload; the server still reads the bytes. */
const logoFormValues = z.object({
  file: z.custom<File>((value) => value instanceof File).superRefine((file, ctx) => {
    if (!(file instanceof File)) return;
    const refuse = (message: string) => ctx.addIssue({ code: "custom", params: { message } });
    if (!ACCEPTED.includes(file.type)) refuse("errors.COMPANY_LOGO_FORMAT");
    else if (file.size > COMPANY_LOGO_MAX_BYTES) refuse("errors.COMPANY_LOGO_TOO_LARGE");
  }),
});
type LogoFormValues = z.infer<typeof logoFormValues>;

/** The chosen file as the page can draw it; undefined while there is none, or it is no picture. */
function usePreview(file: File | undefined): string | undefined {
  const [preview, setPreview] = useState<{ file: File; url: string }>();
  useEffect(() => {
    if (file === undefined || !ACCEPTED.includes(file.type)) return;
    let current = true;
    dataUrl(file).then(
      (url) => {
        const picture = new Image();
        picture.onload = () => current && setPreview({ file, url });
        picture.src = url;
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [file]);
  return preview?.file === file ? preview?.url : undefined;
}

const LogoFileField = kitField(function LogoFileField({ name, label, help }: KitFieldProps) {
  const { t } = useTranslation();
  const { field, frame, describedBy, required, error } = useKitField(name, help);
  const file = field.value instanceof File ? field.value : undefined;
  const preview = usePreview(error === undefined ? file : undefined);
  return (
    <FieldFrame label={label} help={help} frame={frame}>
      <input
        id={frame.id}
        ref={field.ref}
        name={field.name}
        type="file"
        accept={ACCEPTED.join(",")}
        aria-required={required}
        aria-invalid={error !== undefined}
        aria-describedby={describedBy}
        onChange={(event) => {
          const chosen = event.target.files?.[0];
          if (chosen !== undefined) field.onChange(chosen);
        }}
        onBlur={field.onBlur}
        className="peer sr-only"
      />
      <label
        htmlFor={frame.id}
        className={cn(
          "flex min-h-11 cursor-pointer flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-input px-3 py-4 text-sm hover:bg-muted/60",
          "peer-focus-visible:outline-2 peer-focus-visible:outline-ring",
          error !== undefined && "border-destructive",
        )}
      >
        {preview !== undefined && (
          <img
            src={preview}
            alt={t("settings.logo.preview")}
            className="h-24 w-full rounded-md bg-muted-foreground/50 object-contain p-3 dark:bg-muted-foreground"
          />
        )}
        <span className="flex max-w-full items-center gap-2 font-medium">
          <ImageUp className="size-4 shrink-0" aria-hidden />
          <span className="truncate">{file?.name ?? t("settings.logo.choose")}</span>
        </span>
        {file !== undefined && <span className="text-xs text-muted-foreground">{t("settings.logo.change")}</span>}
      </label>
    </FieldFrame>
  );
}, "file");

/**
 * Adds or replaces the company's logo (#350, #889): the file goes up first,
 * then `set-company-logo` names it. A retry sends the same upload again.
 */
export function CompanyLogoForm({
  settings,
  client = commandClient,
  upload = uploadArtifact,
  onSaved,
  onDismiss,
}: CompanyFormProps & { upload?: typeof uploadArtifact; onSaved?: () => void }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const refresh = useRefreshCompanySettings();
  const conflict = useCompanyConflict(onDismiss);
  const [intent] = useState(() => createCommandIntent<SetCompanyLogoPayload>(client, "set-company-logo", 1));
  const [uploads] = useState(() => new Map<File, { artifactId: string; sent: boolean }>());

  async function send({ file }: LogoFormValues): Promise<CommandFormSent> {
    const token = sessionStore.getToken();
    if (token === undefined) return { ok: false, code: "AUTH_REQUIRED" };
    const held = uploads.get(file) ?? { artifactId: crypto.randomUUID(), sent: false };
    uploads.set(file, held);
    if (!held.sent) {
      const sent = await upload(held.artifactId, file, file.name, token, undefined, COMPANY_LOGO_PURPOSE);
      if (!sent.ok) {
        return { ok: false, code: sent.code === "UNSUPPORTED_MEDIA_TYPE" ? "COMPANY_LOGO_FORMAT" : sent.code };
      }
      held.sent = true;
    }
    return intent.submit({ artifactId: held.artifactId }, { expectedVersion: settings.version });
  }

  const form = useCommandForm(logoFormValues, "set-company-logo", 1, {
    defaults: () => ({}),
    send,
    success: { namespace: "settings", message: "logoSaved" },
    onDone: () => {
      onSaved?.();
      void refresh();
    },
    onDismiss,
    client,
  });

  return (
    <FormLayout
      kind="quick-entry"
      form={form}
      title={label(settings.logo === null ? "set-company-logo" : { command: "set-company-logo", intent: "replace" })}
      description={t("settings.logo.where")}
      {...conflict}
    >
      <LogoFileField name="file" label={t("settings.logo.file")} help={t("settings.logo.formats")} />
    </FormLayout>
  );
}
