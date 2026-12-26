import { useState } from "react";
import { LoaderCircle, Printer } from "lucide-react";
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
  const [busy, setBusy] = useState(false);
  const onClick = async () => {
    setBusy(true);
    await print(build);
    setBusy(false);
  };
  return (
    <Button type="button" variant="outline" disabled={busy} aria-busy={busy} onClick={() => void onClick()}>
      {busy ? <LoaderCircle className="motion-safe:animate-spin" aria-hidden /> : <Printer aria-hidden />}
      {label ?? t("common.print")}
    </Button>
  );
}
