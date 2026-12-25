import { useTranslation } from "react-i18next";

/** In a money column, where nothing was posted: a zero would be a result nobody recorded. */
export function NoEntries() {
  const { t } = useTranslation();
  return <span className="block text-right text-muted-foreground">{t("finance.overview.change.nothingPosted")}</span>;
}
