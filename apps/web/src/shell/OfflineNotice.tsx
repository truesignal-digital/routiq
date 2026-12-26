import { WifiOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useOnline } from "@/lib/online";

/**
 * Under the site header while the device has no connection (#576), and held
 * under it on scroll like the header (h-14). It takes no room and no taps: one
 * line over the 24 px every page keeps free above its title (PageContainer),
 * so the page stays still when the connection comes and goes. A phone shows
 * the first sentence and cuts the second. The live region stays mounted so the
 * change is announced, not just drawn.
 */
export function OfflineNotice() {
  const online = useOnline();
  const { t } = useTranslation();
  return (
    <div role="status" aria-live="polite" className="pointer-events-none sticky top-14 z-10 h-0">
      {!online && (
        <p className="flex h-6 items-center gap-2 border-b bg-muted px-4 text-xs text-muted-foreground">
          <WifiOff className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{t("shell.offline.banner")}</span>
        </p>
      )}
    </div>
  );
}
