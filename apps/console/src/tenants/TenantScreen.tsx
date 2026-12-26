import type { ConsoleWorkspace } from "@routiq/contracts/console";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useTranslation } from "react-i18next";
import { buttonVariants } from "@/components/ui/button";
import { formatDate } from "../lib/format";
import { ConsoleError } from "../lib/request";
import { useTabTitle } from "../shell/tab-title";
import { Changes } from "./Changes";
import { typeText } from "./labels";
import { ModuleSwitches } from "./ModuleSwitches";
import { Loading, ReadFailed, Section } from "./parts";
import { changesQuery, workspaceQuery } from "./queries";

export function TenantScreen() {
  const { slug } = useParams({ from: "/app/companies/$slug" });
  return <Tenant key={slug} slug={slug} />;
}

function Tenant({ slug }: { slug: string }) {
  const { t } = useTranslation();
  const setup = useQuery(workspaceQuery(slug));
  const changes = useInfiniteQuery(changesQuery(slug));
  const company = setup.data;
  useTabTitle(company?.name ?? slug);

  if (setup.error instanceof ConsoleError && setup.error.code === "WORKSPACE_NOT_FOUND") {
    return <UnknownCompany slug={slug} />;
  }
  return (
    <>
      <Link
        to="/"
        className="-mt-3 mb-1 -ml-1 inline-flex min-h-11 items-center gap-1 rounded-lg pr-2 text-sm text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 md:hidden"
      >
        <ChevronLeft aria-hidden className="size-4" />
        {t("companies.title")}
      </Link>
      {company !== undefined && <Heading company={company} />}
      {setup.isError && (
        <ReadFailed
          className="mt-4"
          error={setup.error}
          onRetry={() => void Promise.all([setup.refetch(), changes.refetch()])}
          retrying={setup.isFetching}
        />
      )}
      {company !== undefined ? (
        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
          <ModuleSwitches
            company={company}
            stale={setup.isError}
            changes={changes.data?.pages.flatMap((page) => page.items) ?? []}
          />
          <Agencies branches={company.branches} />
          <Changes list={changes} />
        </div>
      ) : (
        !setup.isError && <Loading rows={6} />
      )}
    </>
  );
}

function Heading({ company }: { company: ConsoleWorkspace }) {
  const { t, i18n } = useTranslation();
  return (
    <>
      <h1 className="font-heading text-2xl font-semibold break-words">{company.name}</h1>
      <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
        <li>{typeText(t, company.presets, i18n.language)}</li>
        <li className="break-all">{t("company.code", { code: company.slug })}</li>
        <li>{t("company.created", { date: formatDate(company.createdAt, i18n.language) })}</li>
      </ul>
    </>
  );
}

function Agencies({ branches }: { branches: ConsoleWorkspace["branches"] }) {
  const { t } = useTranslation();
  return (
    <Section title={t("company.agencies.title")} className="lg:row-span-2">
      {branches.length === 0 ? (
        <p className="text-muted-foreground">{t("companies.noAgency")}</p>
      ) : (
        <ul className="divide-y">
          {branches.map((branch) => (
            <li key={branch.code} className="flex items-baseline justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
              <span className="min-w-0">
                <span className="block font-medium break-words">{branch.name}</span>
                <span className="text-xs text-muted-foreground">{branch.code}</span>
              </span>
              {!branch.active && <span className="text-muted-foreground">{t("company.agencies.inactive")}</span>}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function UnknownCompany({ slug }: { slug: string }) {
  const { t } = useTranslation();
  return (
    <>
      <h1 className="font-heading text-2xl font-semibold">{t("company.unknown.title")}</h1>
      <p className="mt-1 mb-6 text-sm break-words text-muted-foreground">{t("company.unknown.body", { code: slug })}</p>
      <Link to="/" className={buttonVariants()}>
        {t("notFound.companies")}
      </Link>
    </>
  );
}
