import { useTranslation } from "react-i18next";
import type { ImportResponse } from "@routiq/contracts";
import type { ImportWords } from "./words.js";

/** Every row that stays out, by why, with the lines to look at in the file. */
export function RowsBehind({ behind, words }: { behind: ImportResponse["behind"]; words: ImportWords }) {
  const { t } = useTranslation();
  return (
    <dl className="flex flex-col gap-2" data-slot="rows-behind">
      {behind.map(({ why, ...some }) => (
        <div key={why}>
          <dt>{t(`imports.behind.${why}`)}</dt>
          <dd className="text-xs text-muted-foreground tabular-nums">{words.lines(some)}</dd>
        </div>
      ))}
    </dl>
  );
}
