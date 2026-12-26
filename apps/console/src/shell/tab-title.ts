import { useEffect } from "react";
import { useTranslation } from "react-i18next";

/** Names the page in the browser's tab, so two companies open side by side can be told apart. */
export function useTabTitle(page: string): void {
  const { t } = useTranslation();
  const title = t("brand.tab", { page });
  useEffect(() => {
    document.title = title;
  }, [title]);
}
