import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useActiveSession } from "../auth/store.js";

/** Reloads both tabs of the People page: a login's row carries its staff record, and a person's row their login. */
export function usePeopleRefresh(): () => Promise<void> {
  const queryClient = useQueryClient();
  const workspaceSlug = useActiveSession()?.workspaceSlug;
  return useCallback(async () => {
    await Promise.all(
      ["members", "persons"].map((list) => queryClient.invalidateQueries({ queryKey: ["ws", workspaceSlug, list] })),
    );
  }, [queryClient, workspaceSlug]);
}
