import { Suspense } from "react";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Printer } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { EmptyState, LoadingState, PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { buttonVariants } from "@/components/ui/button";
import { offeredForms } from "@/forms/forms.js";
import { useRecordCrumb } from "@/shell/record-crumb.js";

const route = getRouteApi("/app/forms/$form");

/** One form of the Forms page (#942): its records, each with a Print button. */
export function FormRecordsScreen() {
  const { t } = useTranslation();
  const me = useMeContext();
  const { form: key } = route.useParams();
  const { search } = route.useSearch();
  const form = offeredForms(me?.role, me?.enabledModules).find((offered) => offered.key === key);
  const name = form === undefined ? undefined : t(`forms.items.${form.key}.name`);
  useRecordCrumb(name);
  if (me === undefined) return <LoadingState label={t("forms.loading")} />;
  const List = form?.records?.list;
  if (form === undefined || List === undefined) {
    return (
      <PageContainer>
        <PageHeader title={t("forms.title")} />
        <EmptyState className="mt-6" icon={<Printer className="size-7" aria-hidden />} message={t("forms.notOffered")} />
        <div className="mt-4 flex justify-center">
          <Link to="/forms" className={buttonVariants({ variant: "outline" })}>
            {t("forms.seeAll")}
          </Link>
        </div>
      </PageContainer>
    );
  }
  return (
    <PageContainer>
      <PageHeader title={name} />
      <div className="mt-6">
        <Suspense fallback={<LoadingState label={t("forms.loading")} />}>
          <List key={form.key} search={search} />
        </Suspense>
      </div>
    </PageContainer>
  );
}
