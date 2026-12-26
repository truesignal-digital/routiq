import { useTranslation } from "react-i18next";
import {
  Sidebar,
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { SidebarBrand } from "./SidebarBrand.js";
import { useCompanyTheme } from "./company-theme.js";

/**
 * The shell's frame while the member loads (#495): the sidebar, the header bar
 * and an empty page at their real sizes, and no rows. Rows then appear in an
 * empty frame; nothing that was drawn moves.
 */
export function ShellPending() {
  const { t } = useTranslation();
  useCompanyTheme(undefined);
  return (
    <SidebarProvider>
      <Sidebar collapsible="icon">
        <SidebarBrand />
      </Sidebar>
      <SidebarInset
        className="min-w-0 [--bottom-bar:calc(4rem+env(safe-area-inset-bottom))] md:[--bottom-bar:0px]"
        aria-busy="true"
      >
        <header
          data-shift-region="header"
          className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 border-b border-border bg-background px-3 sm:px-4"
        >
          {/* Inert: this frame is replaced when the member arrives, and a menu
              opened here would close by itself. */}
          <SidebarTrigger aria-label={t("shell.toggleSidebar")} className="-ms-1 size-7 max-md:hidden" disabled />
        </header>
        <div data-shift-region="page" role="status" className="flex min-w-0 flex-1 flex-col pb-(--bottom-bar)">
          <span className="sr-only">{t("shell.pageLoading")}</span>
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}

