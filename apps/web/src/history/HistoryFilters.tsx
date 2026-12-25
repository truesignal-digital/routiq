import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { HistoryPerson } from "@routiq/contracts";
import { DataTablePhoneFilters, DataTableSelectFilter } from "@/components/data-table.js";
import { DateRangePicker } from "@/components/date-range-picker.js";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useIsMobile } from "@/hooks/use-mobile";

export interface HistoryFilterValues {
  kind?: string | undefined;
  person?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

/** The filters of a history, placed and worded like a list's toolbar. */
export function HistoryFilters({
  kinds,
  people,
  values,
  onChange,
}: {
  /** What a line can be about; left out where a record's history has one subject. */
  kinds?: readonly { value: string; label: string }[];
  people: readonly HistoryPerson[];
  values: HistoryFilterValues;
  onChange: (values: HistoryFilterValues) => void;
}) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const activeCount =
    [values.kind, values.person].filter((value) => value !== undefined).length +
    (values.from !== undefined || values.to !== undefined ? 1 : 0);
  // The dates come as two calls in a row, so each builds on the last one made.
  let current = values;
  const set = (patch: HistoryFilterValues) => {
    current = { ...current, ...patch };
    onChange(current);
  };
  const clear = () => set({ kind: undefined, person: undefined, from: undefined, to: undefined });

  const names = people.map((person) => ({ value: person.principalId, label: person.displayName }));
  if (values.person !== undefined && !names.some((name) => name.value === values.person))
    names.push({ value: values.person, label: t("history.actor.unknown") });

  const controls = (
    <>
      {kinds !== undefined && kinds.length > 1 && (
        <DataTableSelectFilter
          filter={{ type: "select", columnId: "kind", placeholder: t("history.filters.kind"), options: [...kinds] }}
          value={values.kind ?? ""}
          resetLabel={t("dataTable.filterAll")}
          showLabel={isMobile}
          onCommit={(value) => set({ kind: value === "" ? undefined : value })}
        />
      )}
      <DataTableSelectFilter
        filter={{ type: "select", columnId: "person", placeholder: t("history.filters.person"), options: names }}
        value={values.person ?? ""}
        resetLabel={t("dataTable.filterAll")}
        showLabel={isMobile}
        onCommit={(value) => set({ person: value === "" ? undefined : value })}
      />
      <div className="flex flex-col gap-2">
        {isMobile && <Label>{t("history.filters.dates")}</Label>}
        <DateRangePicker
          fromValue={values.from}
          toValue={values.to}
          onFromChange={(value) => set({ from: value === "" ? undefined : value })}
          onToChange={(value) => set({ to: value === "" ? undefined : value })}
        />
      </div>
    </>
  );

  return (
    <div className="flex flex-wrap items-center gap-2">
      {isMobile ? (
        <DataTablePhoneFilters activeCount={activeCount} open={open} onOpenChange={setOpen} onClear={clear}>
          {controls}
        </DataTablePhoneFilters>
      ) : (
        <>
          {controls}
          {activeCount > 0 && (
            <Button variant="ghost" size="desktop-sm" onClick={clear}>
              {t("dataTable.clearFilters")}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
