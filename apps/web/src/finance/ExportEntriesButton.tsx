import { FileText } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { EntriesExportParams } from "./exportEntries.js";
import { useExportEntries } from "./useExportEntries.js";

export function ExportEntriesButton({ params }: { params: EntriesExportParams }) {
  const { t } = useTranslation();
  const { exportEntries, preparing } = useExportEntries(params);
  return (
    <Button
      type="button"
      variant="outline"
      size="desktop-sm"
      disabled={preparing}
      data-slot="entries-export"
      onClick={exportEntries}
    >
      <FileText aria-hidden />
      {preparing ? t("finance.export.preparing") : t("finance.export.button")}
    </Button>
  );
}
