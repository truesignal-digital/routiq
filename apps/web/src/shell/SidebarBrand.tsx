import { useEffect } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { CompanyLogo } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { useActiveSession } from "@/auth/store.js";
import { CompanyInitial, CompanyLogoImage } from "@/components/brand/company-logo";
import { ByRoutiq, RoutiqLogo } from "@/components/brand/routiq-logo";
import { SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { readLogoHint, writeLogoHint } from "./company-logo-hint.js";

/** Width over height: from here a logo reads as a name of its own, and needs none beside it. */
const WIDE = 1.6;
/** From here it takes the row's whole width, with "by ROUTIQ" under it. */
const VERY_WIDE = 4;
const RAIL_SIZE = 24;

/** The company's logo in the room the row has, and "by ROUTIQ" beside or under it. */
function CompanyBrand({ logo, name, railOnly }: { logo: CompanyLogo; name: string; railOnly: boolean }) {
  const ratio = logo.width / logo.height;
  if (railOnly) {
    return ratio <= 2 ? (
      <CompanyLogoImage logo={logo} name={name} max={{ width: RAIL_SIZE, height: RAIL_SIZE }} />
    ) : (
      <CompanyInitial name={name} size={RAIL_SIZE} />
    );
  }
  if (ratio >= VERY_WIDE) {
    return (
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        <CompanyLogoImage logo={logo} name={name} max={{ width: 200, height: 26 }} />
        <ByRoutiq />
      </span>
    );
  }
  if (ratio >= WIDE) {
    return (
      <span className="flex min-w-0 items-end gap-2.5">
        <CompanyLogoImage logo={logo} name={name} max={{ width: 132, height: 32 }} />
        <ByRoutiq />
      </span>
    );
  }
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <CompanyLogoImage logo={logo} name={name} max={{ width: 48, height: 32 }} named={false} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm leading-tight font-semibold">{name}</span>
        <ByRoutiq />
      </span>
    </span>
  );
}

/**
 * The logo row: the company's own logo where it set one (#889), ROUTIQ's
 * otherwise. Its own module so ShellPending can draw the same row while the
 * member loads (#495) without pulling the whole sidebar into the first load.
 */
export function SidebarBrand({ onClick }: { onClick?: () => void }) {
  const { t } = useTranslation();
  const { isMobile, state } = useSidebar();
  const railOnly = state === "collapsed" && !isMobile;
  const me = useMeContext();
  const workspaceSlug = useActiveSession()?.workspaceSlug;
  const logo = me?.companyLogo;

  useEffect(() => {
    if (me !== undefined && workspaceSlug !== undefined) writeLogoHint(workspaceSlug, me.companyLogo !== undefined);
  }, [me, workspaceSlug]);

  return (
    <SidebarHeader>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            size="lg"
            className="group-data-[collapsible=icon]:p-1!"
            onClick={onClick}
            render={<Link to="/" />}
          >
            {me !== undefined && logo !== undefined ? (
              <CompanyBrand logo={logo} name={me.workspaceName} railOnly={railOnly} />
            ) : me === undefined && readLogoHint(workspaceSlug) ? (
              <span className="sr-only">{t("home.title")}</span>
            ) : (
              <RoutiqLogo
                markClassName="size-8! group-data-[collapsible=icon]:size-6!"
                markTitle={railOnly ? t("brand.mark") : undefined}
                wordmarkClassName="text-base group-data-[collapsible=icon]:hidden"
              />
            )}
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarHeader>
  );
}
