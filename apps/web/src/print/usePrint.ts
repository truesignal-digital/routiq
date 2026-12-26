import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { notifyPrintFailed } from "../lib/notify.js";
import { useCurrentBranch } from "../shell/branch-context.js";
import type { Paper, PaperContext } from "./paper.js";

/** One document at a time: a second tap while the first is being laid out would take its pages away. */
let printing = false;

/**
 * Prints a document described as a `Paper`. The layout, the words and the
 * document itself load when someone prints, so `build` imports its module's
 * paper: `print(async (paper) => (await import("./x-paper.js")).xPaper(record, paper))`.
 * Settles once the browser has been asked to print, whether or not it worked.
 */
export function usePrint(): (build: (context: PaperContext) => Paper | Promise<Paper>) => Promise<void> {
  const me = useMeContext();
  const session = useActiveSession();
  const queryClient = useQueryClient();
  const { currentBranch, options } = useCurrentBranch();
  return useCallback(
    async (build) => {
      if (me === undefined || printing) return;
      printing = true;
      await import("./print-paper.js")
        .then(({ printPaper }) =>
          printPaper({
            build,
            me,
            workspaceSlug: session?.workspaceSlug,
            queryClient,
            currentBranch: currentBranch ?? null,
            branches: options,
          }),
        )
        .catch(notifyPrintFailed)
        .finally(() => {
          printing = false;
        });
    },
    [me, session?.workspaceSlug, queryClient, currentBranch, options],
  );
}
