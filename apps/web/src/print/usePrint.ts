import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { notifyPrintFailed } from "../lib/notify.js";
import { useCurrentBranch } from "../shell/branch-context.js";
import { lazyPaper } from "./lazy-paper.js";
import type { Paper, PaperContext } from "./paper.js";

const printPages = lazyPaper(() => import("./print-paper.js"));

/** One document at a time: a second tap while the first is being laid out would take its pages away. */
let printing = false;
const watchers = new Set<() => void>();

function setPrinting(now: boolean): void {
  printing = now;
  for (const tell of watchers) tell();
}

/** Whether a document is being made ready, so every other Print button can say it has to wait. */
export function usePrinting(): boolean {
  return useSyncExternalStore(
    (tell) => {
      watchers.add(tell);
      return () => watchers.delete(tell);
    },
    () => printing,
  );
}

/**
 * Prints a document described as a `Paper`. The layout, the words and the
 * document itself load on their own, so `build` waits for its module's paper:
 * `print(async (paper) => (await xPapers()).xPaper(record, paper))`.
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
      setPrinting(true);
      await printPages()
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
          setPrinting(false);
        });
    },
    [me, session?.workspaceSlug, queryClient, currentBranch, options],
  );
}
