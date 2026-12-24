import type { RouterHistory } from "@tanstack/react-router";
import { useEffect, useRef, type RefObject } from "react";

/** Every open window, the one on top last. */
const windows: RefObject<() => void>[] = [];
let history: RouterHistory | undefined;

/**
 * The phone's Back button closes the window on top instead of leaving the
 * page under it, which would lose what was typed. Called once, with the
 * router's history; without it (a test, a story) windows only close by hand.
 */
export function connectBackButton(routerHistory: RouterHistory): () => void {
  history = routerHistory;
  const release = routerHistory.block({
    enableBeforeUnload: false,
    blockerFn: ({ action }) => {
      const top = windows.at(-1);
      if (action !== "BACK" || top === undefined) return false;
      top.current();
      return true;
    },
  });
  return () => {
    release();
    history = undefined;
  };
}

/** While `open`, Back runs `onBack` instead of leaving the page. */
export function useBackButton(open: boolean, onBack: () => void): void {
  const latest = useRef(onBack);
  useEffect(() => {
    latest.current = onBack;
  });
  useEffect(() => {
    if (!open) return;
    windows.push(latest);
    // On the first page of the visit, Back would close the app itself: give it a step to take.
    if (history !== undefined && !history.canGoBack()) history.push(history.location.href);
    return () => {
      windows.splice(windows.indexOf(latest), 1);
    };
  }, [open]);
}
