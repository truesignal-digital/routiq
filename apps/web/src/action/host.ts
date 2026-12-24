import { createContext, useContext } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useActiveSession } from "../auth/store.js";

/** Set by the Action dialog around the form it shows. */
export const ActionCloseContext = createContext<() => void>(() => undefined);

export interface ActionHost {
  /** Closes the whole Action dialog. */
  close: () => void;
  /**
   * After the form's command committed. Action opens over any page, and the
   * form refreshes only its own module's reads, so the first page's figures
   * and its to-do list are read again here.
   */
  saved: () => void;
}

/** What a form opened from Action needs of its host; a module's Action form passes it to its own form. */
export function useActionHost(): ActionHost {
  const close = useContext(ActionCloseContext);
  const queryClient = useQueryClient();
  const slug = useActiveSession()?.workspaceSlug;
  return {
    close,
    saved: () => {
      for (const read of ["dashboard", "attention"]) {
        void queryClient.invalidateQueries({ queryKey: ["ws", slug, read] });
      }
    },
  };
}
