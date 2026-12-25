import { useState } from "react";
import { useTranslation } from "react-i18next";
import { notifyCommandError, notifyCommandSuccess } from "@/lib/notify.js";
import { downloadEntriesExport, type EntriesExportParams } from "./exportEntries.js";

/** Export to Excel (#429): the list as it is filtered, with a Check sheet. */
export function useExportEntries(params: EntriesExportParams) {
  const { i18n } = useTranslation();
  const [preparing, setPreparing] = useState(false);
  const run = async () => {
    setPreparing(true);
    try {
      const result = await downloadEntriesExport(params, i18n.language);
      // Say where the file went: the browser may save it without showing anything (#775).
      if (result.ok) notifyCommandSuccess("finance", "exported", [], { values: { fileName: result.fileName } });
      else notifyCommandError("finance", result.code);
    } finally {
      setPreparing(false);
    }
  };
  return { exportEntries: () => void run(), preparing };
}
