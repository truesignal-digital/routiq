import { useMemo, useState, type Ref } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { inventoryItemNameKey as nameKey, type SupplierType, type SupplierTypeChoice } from "@routiq/contracts";
import { FieldFrame, useKitField, type KitFieldProps } from "@/components/form/field.js";
import { kitField } from "@/components/form/form-layout.js";
import { useCategories } from "../categories/useCategories.js";
import { localizedLabel } from "../lib/format.js";

/** The words of a new type fit the category label the server creates. */
const TYPE_LABEL_MAX = 60;

type Row = { kind: "type"; type: SupplierType } | { kind: "create"; label: string };

const rowKey = (row: Row) => (row.kind === "type" ? row.type.code : `create:${nameKey(row.label)}`);

export interface SupplierTypePickerProps {
  id: string;
  inputRef?: Ref<HTMLInputElement> | undefined;
  name?: string | undefined;
  value: SupplierTypeChoice | undefined;
  onChange: (value: SupplierTypeChoice | undefined) => void;
  onBlur?: (() => void) | undefined;
  /** The type the supplier has now: still shown when the company no longer offers it. */
  current?: SupplierType | undefined;
  disabled?: boolean | undefined;
  required?: boolean | undefined;
  invalid?: boolean | undefined;
  describedBy?: string | undefined;
}

/**
 * What a supplier sells, found by typing part of it (#888). The list is the
 * company's own; words it does not hold yet are offered as a new type, created
 * with the supplier and there for everyone the next time.
 */
export function SupplierTypePicker({
  id,
  inputRef,
  name,
  value,
  onChange,
  onBlur,
  current,
  disabled = false,
  required = false,
  invalid = false,
  describedBy,
}: SupplierTypePickerProps) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState("");
  const categories = useCategories("SUPPLIER_TYPE");
  const types = useMemo<SupplierType[]>(() => {
    const offered = categories.data ?? [];
    return current === undefined || offered.some((type) => type.code === current.code) ? offered : [...offered, current];
  }, [categories.data, current]);

  const typed = query.trim();
  const rows = useMemo<Row[]>(() => {
    const key = nameKey(typed);
    const words = (type: SupplierType) => [nameKey(type.labelFr), nameKey(type.labelEn)];
    const matches = types.filter((type) => words(type).some((word) => word.includes(key)));
    const offered: Row[] = matches.map((type) => ({ kind: "type", type }));
    const known = matches.some((type) => words(type).includes(key));
    if (key !== "" && !known && categories.isSuccess) offered.push({ kind: "create", label: typed });
    return offered;
  }, [types, typed, categories.isSuccess]);

  const selected = useMemo<Row | null>(() => {
    if (value === undefined) return null;
    if ("label" in value) return { kind: "create", label: value.label };
    const type = types.find((option) => option.code === value.code);
    return type === undefined ? null : { kind: "type", type };
  }, [value, types]);

  const label = (row: Row) => (row.kind === "type" ? localizedLabel(row.type, i18n.language) : row.label);

  return (
    <Combobox.Root<Row>
      items={rows}
      filter={null}
      autoHighlight
      value={selected}
      disabled={disabled}
      itemToStringLabel={label}
      isItemEqualToValue={(row, held) => rowKey(row) === rowKey(held)}
      onInputValueChange={(next, details) => {
        if (details.reason === "input-change") setQuery(next);
      }}
      onOpenChange={(open) => {
        if (open) return;
        setQuery("");
        onBlur?.();
      }}
      onValueChange={(row) => {
        if (row === null) onChange(undefined);
        else onChange(row.kind === "type" ? { code: row.type.code } : { label: row.label });
      }}
    >
      <Combobox.InputGroup className="relative">
        <Combobox.Input
          id={id}
          ref={inputRef}
          name={name}
          maxLength={TYPE_LABEL_MAX}
          placeholder={t("suppliers.type.placeholder")}
          autoComplete="off"
          aria-required={required || undefined}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          className="h-11 w-full min-w-0 rounded-lg border border-input bg-transparent ps-2.5 pe-11 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive md:text-sm dark:bg-input/30"
        />
        <Combobox.Trigger
          aria-label={t("suppliers.type.open")}
          className="absolute inset-y-0 end-0 flex w-11 items-center justify-center text-muted-foreground"
        >
          <ChevronsUpDown className="size-4 opacity-50" aria-hidden />
        </Combobox.Trigger>
      </Combobox.InputGroup>
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} className="isolate z-50">
          <Combobox.Popup className="max-h-[min(var(--available-height),18rem)] w-(--anchor-width) max-w-(--available-width) overflow-y-auto overscroll-contain rounded-lg bg-popover p-1 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10">
            <Combobox.Status>
              {(categories.isPending || categories.isError) && (
                <p className="px-2 py-3 text-sm text-muted-foreground">
                  {t(categories.isError ? "suppliers.type.loadFailed" : "suppliers.type.loading")}
                </p>
              )}
            </Combobox.Status>
            <Combobox.List>
              {(row: Row) => (
                <Combobox.Item
                  key={rowKey(row)}
                  value={row}
                  className="flex min-h-11 cursor-default items-center gap-2 rounded-md px-2 outline-none select-none data-highlighted:bg-muted"
                >
                  {row.kind === "create" ? (
                    <>
                      <Plus className="size-4 shrink-0" aria-hidden />
                      <span className="min-w-0 font-medium break-words">
                        {t("suppliers.type.create", { name: row.label })}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1 truncate">{label(row)}</span>
                      <Combobox.ItemIndicator className="shrink-0">
                        <Check className="size-4" aria-hidden />
                      </Combobox.ItemIndicator>
                    </>
                  )}
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}

/** The field kit's supplier type: the form holds a type's code, or the words of a new one. */
export const SupplierTypeField = kitField(function SupplierTypeField({
  name,
  label,
  help,
  disabled,
  current,
}: KitFieldProps & { current?: SupplierType | undefined }) {
  const { field, frame, describedBy, required, error } = useKitField(name, help);
  return (
    <FieldFrame label={label} help={help} frame={frame}>
      <SupplierTypePicker
        id={frame.id}
        inputRef={field.ref}
        name={field.name}
        value={field.value as SupplierTypeChoice | undefined}
        onChange={field.onChange}
        onBlur={field.onBlur}
        current={current}
        disabled={disabled}
        required={required}
        invalid={error !== undefined}
        describedBy={describedBy}
      />
    </FieldFrame>
  );
}, "choice");
