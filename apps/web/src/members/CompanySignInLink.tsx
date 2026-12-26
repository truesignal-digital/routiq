import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useActiveSession } from "@/auth/store.js";
import { Button } from "@/components/ui/button";

/** What an administrator sends someone new, so they never type the company code. It fills in the form and signs nobody in. */
export function CompanySignInLink() {
  const { t } = useTranslation();
  const company = useActiveSession()?.workspaceSlug;
  const [answer, setAnswer] = useState<"copied" | "notCopied">();
  if (company === undefined) return null;
  const link = `${window.location.origin}/login?company=${encodeURIComponent(company)}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setAnswer("copied");
    } catch {
      setAnswer("notCopied");
    }
  }

  return (
    <section className="mt-5 flex flex-wrap items-center gap-3 rounded-xl border p-3 text-sm">
      <div className="min-w-0 flex-1 basis-48">
        <h2 className="font-medium">{t("users.signInLink.title")}</h2>
        <p className="text-muted-foreground">{t("users.signInLink.hint")}</p>
        <p className="mt-1 break-all">{link}</p>
        {answer === "notCopied" && (
          <p role="alert" className="mt-1 text-destructive">
            {t("users.signInLink.notCopied")}
          </p>
        )}
      </div>
      <Button type="button" variant="outline" onClick={() => void copy()}>
        <span aria-live="polite">{t(answer === "copied" ? "users.signInLink.copied" : "users.signInLink.copy")}</span>
      </Button>
    </section>
  );
}
