import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { notifyPrintFailed } from "../lib/notify.js";
import { useCurrentBranch } from "../shell/branch-context.js";
import type { Paper, PaperContext } from "./paper.js";

/**
 * Prints a document described as a `Paper`. The layout, the words and the
 * document itself load when someone prints, so `build` imports its module's
 * paper: `print(async (paper) => (await import("./x-paper.js")).xPaper(record, paper))`.
 */
export function usePrint(): (build: (context: PaperContext) => Paper | Promise<Paper>) => void {
  const me = useMeContext();
  const session = useActiveSession();
  const queryClient = useQueryClient();
  const { currentBranch, options } = useCurrentBranch();
  return useCallback(
    (build) => {
      if (me === undefined) return;
      import("./print-paper.js")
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
        .catch(notifyPrintFailed);
    },
    [me, session?.workspaceSlug, queryClient, currentBranch, options],
  );
}
