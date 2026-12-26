import { useQueryClient } from "@tanstack/react-query";
import { useActiveSession } from "../auth/store.js";

/** After a supplier is written: the lists of suppliers, and their types, which the same command may have added to. */
export function useSupplierRefresh(): () => Promise<void> {
  const queryClient = useQueryClient();
  const slug = useActiveSession()?.workspaceSlug;
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["ws", slug, "suppliers"] }),
      queryClient.invalidateQueries({ queryKey: ["ws", slug, "categories", "SUPPLIER_TYPE"] }),
    ]);
  };
}
