import { ArrowRight } from "lucide-react";
import { useTranslation } from "react-i18next";

/** What saving will change, in sentences, kept up to date while the person edits. */
export function WhatChanges({ lines, effect }: { lines: readonly string[]; effect?: string | undefined }) {
  const { t } = useTranslation();
  return (
    <div role="status" data-slot="what-changes" className="rounded-lg bg-muted px-3 py-2.5 text-sm">
      {lines.length === 0 ? (
        <p className="text-muted-foreground">{t("users.changes.none")}</p>
      ) : (
        <>
          <ul className="flex flex-col gap-1.5">
            {lines.map((line) => (
              <li key={line} className="flex items-start gap-2 font-medium">
                <ArrowRight className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                <span className="min-w-0">{line}</span>
              </li>
            ))}
          </ul>
          {effect !== undefined && <p className="mt-1.5 pl-6 text-muted-foreground">{effect}</p>}
        </>
      )}
    </div>
  );
}
