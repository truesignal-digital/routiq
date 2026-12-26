import { useCallback, useMemo } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { DataTableFilterValues } from "@/components/data-table";

/**
 * A list's filters, held in its address, so a filtered list survives reload
 * and Back and can be sent to someone. Each key is a `columnId` of the list's
 * `filters` and a parameter of its route's `validateSearch`, which drops what
 * it does not know.
 */
export function useUrlFilters<K extends string>(
  keys: readonly K[],
): [values: Partial<Record<K, string>>, onFilterChange: (values: DataTableFilterValues) => void] {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const held = JSON.stringify(keys.map((key) => (typeof search[key] === "string" ? [key, search[key]] : [])));
  const values = useMemo(
    () => Object.fromEntries((JSON.parse(held) as [K, string][]).filter((entry) => entry.length > 0)) as Partial<Record<K, string>>,
    [held],
  );
  const names = keys.join();
  const onFilterChange = useCallback(
    (next: DataTableFilterValues) =>
      void navigate({
        to: ".",
        replace: true,
        resetScroll: false,
        search: (previous: Record<string, unknown>) => ({
          ...previous,
          ...Object.fromEntries(names.split(",").map((key) => [key, next[key] || undefined])),
        }),
      } as never),
    [names, navigate],
  );
  return [values, onFilterChange];
}
