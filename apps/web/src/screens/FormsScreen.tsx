import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ListChecks, Printer } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { useActiveSession } from "@/auth/store.js";
import { EmptyState, LoadingState, PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { buttonVariants } from "@/components/ui/button";
import { offeredForms, type OfferedForm } from "@/forms/forms.js";
import { cn } from "@/lib/utils";
import { PrintButton } from "@/print/PrintButton.js";

/**
 * Every paper this person can print, in one place (#942). A form filled in by
 * hand prints from here; a paper of one record opens the list of them, so
 * nobody has to know which page the record lives on.
 */
export function FormsScreen() {
  const { t } = useTranslation();
  const me = useMeContext();
  const forms = offeredForms(me?.role, me?.enabledModules);
  return (
    <PageContainer>
      <PageHeader title={t("forms.title")} />
      {me === undefined ? (
        <LoadingState className="mt-6" label={t("forms.loading")} />
      ) : forms.length === 0 ? (
        <EmptyState className="mt-6" icon={<Printer className="size-7" aria-hidden />} message={t("forms.notOffered")} />
      ) : (
        <ul className="mt-6 divide-y rounded-2xl border bg-card">
          {forms.map((form) => (
            <FormRow key={form.key} form={form} />
          ))}
        </ul>
      )}
    </PageContainer>
  );
}

function FormRow({ form: { key, icon: Icon, blank, records, page } }: { form: OfferedForm }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const workspaceSlug = useActiveSession()?.workspaceSlug;
  const name = t(`forms.items.${key}.name`);
  return (
    <li className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:gap-4">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Icon className="size-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <h2 className="font-semibold">{name}</h2>
          <p className="text-sm text-muted-foreground">{t(`forms.items.${key}.when`)}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 md:justify-end">
        {blank !== undefined && (
          <PrintButton
            label={t("common.printBlank")}
            of={name}
            build={(context) => blank.build(context, { queryClient, workspaceSlug })}
          />
        )}
        {records !== undefined && (
          <Link
            to="/forms/$form"
            params={{ form: key }}
            aria-label={`${t("forms.choose")}, ${name}`}
            className={cn(buttonVariants({ variant: "outline" }))}
          >
            <ListChecks aria-hidden />
            {t("forms.choose")}
          </Link>
        )}
        {page !== undefined && (
          <Link
            to={page.to}
            aria-label={`${t("forms.open")}, ${name}`}
            className={cn(buttonVariants({ variant: "outline" }))}
          >
            <Printer aria-hidden />
            {t("forms.open")}
          </Link>
        )}
      </div>
    </li>
  );
}
