import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { workspaceQuery } from "../tenants/queries";

/** Where this page is. The company's name comes from what the page itself has read. */
export function Trail() {
  const { t } = useTranslation();
  const { slug } = useParams({ strict: false });
  const { data: company } = useQuery({ ...workspaceQuery(slug ?? ""), enabled: false });
  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList>
        <BreadcrumbItem>
          {slug === undefined ? (
            <BreadcrumbPage className="font-semibold">{t("companies.title")}</BreadcrumbPage>
          ) : (
            <BreadcrumbLink render={<Link to="/" />}>{t("companies.title")}</BreadcrumbLink>
          )}
        </BreadcrumbItem>
        {slug !== undefined && (
          <>
            <BreadcrumbSeparator />
            <BreadcrumbItem className="min-w-0">
              <BreadcrumbPage className="truncate font-semibold">{company?.name ?? slug}</BreadcrumbPage>
            </BreadcrumbItem>
          </>
        )}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
