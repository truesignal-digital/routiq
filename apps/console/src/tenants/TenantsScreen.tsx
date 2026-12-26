import type { ReactNode } from "react";
import type { ConsoleWorkspace } from "@routiq/contracts/console";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { formatList } from "../lib/format";
import { useTabTitle } from "../shell/tab-title";
import { moduleNames, typeText } from "./labels";
import { Loading, MoreOf, ReadFailed } from "./parts";
import { workspacesQuery } from "./queries";

const AGENCIES_SHOWN = 3;

export function TenantsScreen() {
  const { t } = useTranslation();
  const companies = useInfiniteQuery(workspacesQuery);
  useTabTitle(t("companies.title"));
  const items = companies.data?.pages.flatMap((page) => page.items);
  return (
    <>
      <h1 className="font-heading text-2xl font-semibold">{t("companies.title")}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{t("companies.lead")}</p>
      <div className="mt-6">
        {items === undefined ? (
          companies.isError ? (
            <ReadFailed
              error={companies.error}
              onRetry={() => void companies.refetch()}
              retrying={companies.isFetching}
            />
          ) : (
            <Loading rows={4} />
          )
        ) : items.length === 0 ? (
          <div className="rounded-xl border bg-card p-6 text-sm">
            <p className="font-medium">{t("companies.empty")}</p>
            <p className="mt-1 text-muted-foreground">{t("companies.emptyHint")}</p>
          </div>
        ) : (
          <>
            <Companies items={items} />
            <MoreOf list={companies} label={t("companies.more")} />
          </>
        )}
      </div>
    </>
  );
}

/** One table on a wide screen, one block per company on a phone. The roles keep it a table where CSS changes `display`. */
function Companies({ items }: { items: ConsoleWorkspace[] }) {
  const { t } = useTranslation();
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <Table role="table" aria-label={t("companies.title")} className="block md:table md:table-fixed">
        <TableHeader role="rowgroup" className="sr-only md:not-sr-only md:table-header-group">
          <TableRow role="row" className="hover:bg-transparent">
            <Head className="md:w-1/4">{t("companies.company")}</Head>
            <Head className="md:w-1/6">{t("companies.type")}</Head>
            <Head className="md:w-1/4">{t("companies.agencies")}</Head>
            <Head>{t("companies.modules")}</Head>
          </TableRow>
        </TableHeader>
        <TableBody role="rowgroup" className="block md:table-row-group">
          {items.map((company) => (
            <Company key={company.slug} company={company} />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function Head({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <TableHead role="columnheader" scope="col" className={cn("text-muted-foreground md:px-4", className)}>
      {children}
    </TableHead>
  );
}

function Company({ company }: { company: ConsoleWorkspace }) {
  const { t, i18n } = useTranslation();
  const on = company.modules.filter((module) => module.enabled).map(({ code }) => code);
  const agencies = company.branches.filter((branch) => branch.active).map(({ name }) => name);
  const hidden = agencies.length - AGENCIES_SHOWN;
  return (
    <TableRow role="row" className="relative block p-4 pr-10 md:table-row md:p-0">
      <Cell className="block md:table-cell">
        <Link
          to="/companies/$slug"
          params={{ slug: company.slug }}
          className="font-medium underline-offset-4 outline-none after:absolute after:inset-0 hover:underline focus-visible:after:ring-3 focus-visible:after:ring-ring focus-visible:after:ring-inset"
        >
          {company.name}
        </Link>
        <p className="mb-1 text-xs text-muted-foreground md:mb-0">{company.slug}</p>
        <ChevronRight
          aria-hidden
          className="absolute top-1/2 right-4 size-4 -translate-y-1/2 text-muted-foreground md:hidden"
        />
      </Cell>
      <Cell className="inline md:table-cell">{typeText(t, company.presets, i18n.language)}</Cell>
      <Cell className="inline before:content-['_·_'] md:table-cell md:before:content-none">
        {agencies.length === 0
          ? t("companies.noAgency")
          : hidden > 0
            ? t("companies.agenciesAndMore", { names: agencies.slice(0, AGENCIES_SHOWN).join(", "), count: hidden })
            : formatList(agencies, i18n.language)}
      </Cell>
      <Cell className="mt-1 block text-muted-foreground md:table-cell md:text-foreground">
        {moduleNames(t, on, i18n.language)}
      </Cell>
    </TableRow>
  );
}

function Cell({ className, children }: { className: string; children: ReactNode }) {
  return (
    <TableCell role="cell" className={cn("p-0 align-top break-words whitespace-normal md:px-4 md:py-3", className)}>
      {children}
    </TableCell>
  );
}
