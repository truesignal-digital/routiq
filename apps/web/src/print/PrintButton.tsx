import { Printer } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { Paper, PaperContext } from "./paper.js";
import { usePrint } from "./usePrint.js";

/** "Print" in a record's header, beside its other actions. */
export function PrintButton({
  build,
  label,
}: {
  build: (context: PaperContext) => Paper | Promise<Paper>;
  /** Names the document where the record around it prints another one. */
  label?: string;
}) {
  const { t } = useTranslation();
  const print = usePrint();
  return (
    <Button type="button" variant="outline" className="desktop:h-9" onClick={() => print(build)}>
      <Printer aria-hidden />
      {label ?? t("common.print")}
    </Button>
  );
}
