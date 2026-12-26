import { useState } from "react";
import { Copy } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

/** The key in groups of four, for a phone that cannot scan. */
export function SecretKey({ secret }: { secret: string }) {
  const { t } = useTranslation();
  const [result, setResult] = useState<"copied" | "failed">();

  async function copy() {
    try {
      await navigator.clipboard.writeText(secret);
      setResult("copied");
    } catch {
      setResult("failed");
    }
  }

  return (
    <div className="grid gap-3 text-sm">
      <p className="text-muted-foreground">{t("setup.secret")}</p>
      <p className="text-base font-medium break-words tabular-nums select-all" translate="no">
        {secret.match(/.{1,4}/g)?.join(" ")}
      </p>
      <Button type="button" variant="outline" onClick={() => void copy()}>
        <Copy aria-hidden />
        {t("setup.copy")}
      </Button>
      <p role="status" className="empty:hidden">
        {result === "copied" && t("setup.copied")}
        {result === "failed" && t("setup.copyFailed")}
      </p>
    </div>
  );
}
