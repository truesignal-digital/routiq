import { QrCode } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmptyState } from "@/components/page";

/** The server does not know the address people open the app at, so a printed code would open nothing. */
export function NoPublicAddress({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <EmptyState
      icon={<QrCode className="size-7" aria-hidden />}
      message={t("assets.codes.noAddress")}
      {...(className === undefined ? {} : { className })}
    />
  );
}
