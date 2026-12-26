import { useState } from "react";
import { LoaderCircle, Printer } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { Paper, PaperContext } from "./paper.js";
import { usePrint, usePrinting } from "./usePrint.js";

/** "Print" in a record's header, beside its other actions. */
export function PrintButton({
  build,
  label,
  of,
}: {
  build: (context: PaperContext) => Paper | Promise<Paper>;
  /** Names the document where the record around it prints another one. */
  label?: string;
  /** The document, for a screen reader, where the button's own words are the same on every line of a list. */
  of?: string;
}) {
  const { t } = useTranslation();
  const print = usePrint();
  const printing = usePrinting();
  const [busy, setBusy] = useState(false);
  const onClick = async () => {
    setBusy(true);
    await print(build);
    setBusy(false);
  };
  return (
    <Button
      type="button"
      variant="outline"
      disabled={busy || printing}
      aria-busy={busy}
      aria-label={of === undefined ? undefined : `${label ?? t("common.print")}, ${of}`}
      onClick={() => void onClick()}
    >
      {busy ? <LoaderCircle className="motion-safe:animate-spin" aria-hidden /> : <Printer aria-hidden />}
      {label ?? t("common.print")}
    </Button>
  );
}
