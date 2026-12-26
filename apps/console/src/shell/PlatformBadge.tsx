import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";

/** On every screen, so staff always see that this is not a company's app. */
export function PlatformBadge() {
  const { t } = useTranslation();
  return <Badge className="rounded-md bg-destructive font-semibold text-background">{t("brand.badge")}</Badge>;
}
