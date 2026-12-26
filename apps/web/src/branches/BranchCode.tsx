import { Lock } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Fact } from "@/components/record-page.js";

/** A branch's code, and why nobody can change it (docs/design/consistency/codes.md). */
export function BranchCode({ code }: { code: string }) {
  const { t } = useTranslation();
  return (
    <dl>
      <Fact
        label={t("branches.form.code")}
        value={
          <>
            <span className="flex items-center gap-1.5 tabular-nums">
              <Lock className="size-3.5 text-muted-foreground" aria-hidden />
              {code}
            </span>
            <span className="mt-1 block text-muted-foreground">{t("branches.form.codeHint")}</span>
          </>
        }
      />
    </dl>
  );
}
