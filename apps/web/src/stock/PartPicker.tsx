import { useId, useMemo, useState, type Ref } from "react";
import { Combobox } from "@base-ui/react/combobox";
import type { TFunction } from "i18next";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { inventoryItemNameKey, type InventoryListItem } from "@routiq/contracts";
import { useDebounce } from "@/lib/useDebounce.js";
import { cn } from "@/lib/utils";
import type { CommandClient } from "../commands/instance.js";
import { CreatePartForm, type PartChoice } from "./PartForms.js";
import { unitWord } from "./unit-word.js";
import { usePartSearch } from "./useInventoryItems.js";

/** One line of the list: a part, or the offer to create the name typed. */
type PickerRow = { kind: "part"; part: PartChoice & Partial<Pick<InventoryListItem, "category" | "onHand">> } | { kind: "create"; name: string };

const rowKey = (row: PickerRow) => (row.kind === "part" ? row.part.id : `create:${row.name}`);

/** "9 pieces in stock"; the unit alone for a part whose balance the list does not hold, as one just created. */
function inStock(t: TFunction, { unit, onHand }: Extract<PickerRow, { kind: "part" }>["part"], branchCode: string | undefined): string {
  if (onHand === undefined) return t(`stock.units.${unit}`);
  const quantity = onHand
    .filter((store) => branchCode === undefined || store.branchCode === branchCode)
    .reduce((sum, store) => sum + store.quantity, 0);
  return quantity === 0
    ? t("stock.levels.noneOnHand")
    : t("stock.picker.onHand", { quantity, unit: unitWord(t, unit, quantity) });
}

/** How long typing pauses before the search goes out: one request per word, not per key. */
export const SEARCH_DEBOUNCE_MS = 250;

export interface PartPickerProps {
  /** The part chosen, or null. */
  value: PartChoice | null;
  onChange: (part: PartChoice | null) => void;
  /** The visible label above the field. */
  label: string;
  /**
   * role-config: whether the viewer may create a part (Direction,
   * Administrateur, Technicien). The host decides; the server enforces.
   */
  canCreate: boolean;
  disabled?: boolean | undefined;
  /** For tests: the client the inline create form writes through. */
  client?: CommandClient | undefined;
  /** A form that holds the part as a field focuses the input through this ref. */
  inputRef?: Ref<HTMLInputElement> | undefined;
  /** The host form's message when no part is picked yet; shown under the field. */
  error?: string | undefined;
  /** The host form's field, so its "what to fix" line can name this one. */
  name?: string | undefined;
  /** Shown with the label: the part is a required field of the host form. */
  required?: boolean | undefined;
  /** The branch whose store the parts leave: the rows say what that store holds, not every store together. */
  branchCode?: string | undefined;
  /** In a list's toolbar: beside the other filters on a computer, the label becomes the placeholder. */
  inToolbar?: boolean | undefined;
}

/**
 * Pick a part as you type (#753): the server searches by the start of the name
 * or of any word, without case or accents, so "fil" finds "Filtre à huile".
 * When no part has the name typed, the last line offers to create it; the
 * create form opens over the current form, and the new part comes back
 * selected, without leaving it. Used by the Parts tab, and later by the
 * receive, issue and count forms.
 */
export function PartPicker({ value, onChange, label, canCreate, disabled, client, inputRef, error, name, required, branchCode, inToolbar = false }: PartPickerProps) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState<string | undefined>(undefined);
  const typed = query.trim();
  const searched = useDebounce(typed, SEARCH_DEBOUNCE_MS);
  const search = usePartSearch(searched);
  const results = search.data ?? [];
  const settled = !search.isPlaceholderData && !search.isFetching && searched === typed;

  const rows = useMemo<PickerRow[]>(() => {
    const parts: PickerRow[] = results.map((part) => ({ kind: "part", part }));
    if (value !== null && !results.some((part) => part.id === value.id)) {
      parts.push({ kind: "part", part: value });
    }
    const key = inventoryItemNameKey(typed);
    const exact = results.some((part) => inventoryItemNameKey(part.name) === key);
    if (canCreate && typed !== "" && settled && !exact) parts.push({ kind: "create", name: typed });
    return parts;
  }, [results, value, typed, canCreate, settled]);

  const selected: PickerRow | null = value === null ? null : { kind: "part", part: value };
  const matches = rows.filter((row) => row.kind === "part" && row.part.id !== value?.id).length;

  let status: string | null = null;
  if (search.isError) status = t("stock.picker.loadFailed");
  else if (typed !== "" && !settled) status = t("stock.picker.searching");
  else if (typed !== "" && matches === 0) status = t("stock.picker.empty");

  return (
    <>
      <Combobox.Root<PickerRow>
        items={rows}
        filter={null}
        value={selected}
        disabled={disabled ?? false}
        itemToStringLabel={(row) => (row.kind === "part" ? row.part.name : "")}
        isItemEqualToValue={(row, current) => rowKey(row) === rowKey(current)}
        onInputValueChange={(next, details) => {
          if (details.reason !== "item-press") setQuery(next);
        }}
        onValueChange={(row) => {
          if (row === null) {
            onChange(null);
            return;
          }
          if (row.kind === "create") {
            setCreating(row.name);
            return;
          }
          onChange({ id: row.part.id, name: row.part.name, unit: row.part.unit });
          setQuery("");
        }}
      >
        <div className={cn("flex flex-col gap-2", inToolbar && "sm:w-64")}>
          <label htmlFor={id} className={cn("text-sm font-medium", inToolbar && "sm:sr-only")}>
            {label}
            {required === true && (
              <span aria-hidden className="text-destructive">
                {" *"}
              </span>
            )}
          </label>
          <Combobox.InputGroup className="relative">
            <Combobox.Input
              id={id}
              ref={inputRef}
              name={name}
              aria-invalid={error === undefined ? undefined : true}
              aria-describedby={error === undefined ? undefined : `${id}-error`}
              placeholder={inToolbar ? `${label}…` : t("stock.picker.placeholder")}
              autoComplete="off"
              className={cn(
                "h-11 w-full min-w-0 rounded-lg border border-input bg-transparent ps-2.5 pe-11 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30",
                inToolbar && "sm:h-8",
                inToolbar && value !== null && "sm:bg-secondary",
              )}
            />
            <Combobox.Trigger
              aria-label={t("stock.picker.open")}
              className="absolute inset-y-0 end-0 flex w-11 items-center justify-center text-muted-foreground"
            >
              <ChevronsUpDown className="size-4" aria-hidden />
            </Combobox.Trigger>
          </Combobox.InputGroup>
          {error !== undefined && (
            <p id={`${id}-error`} className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>

        <Combobox.Portal>
          <Combobox.Positioner sideOffset={4} className="isolate z-50">
            <Combobox.Popup
              aria-busy={!settled || undefined}
              className="max-h-[min(var(--available-height),22rem)] w-(--anchor-width) max-w-(--available-width) overflow-y-auto overscroll-contain rounded-lg bg-popover p-1 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10"
            >
              <Combobox.Status>
                {status !== null && <p className="px-2 py-3 text-sm text-muted-foreground">{status}</p>}
              </Combobox.Status>
              <Combobox.List>
                {(row: PickerRow) =>
                  row.kind === "create" ? (
                    <Combobox.Item
                      key={rowKey(row)}
                      value={row}
                      className="flex min-h-11 cursor-default items-center gap-2 rounded-md border-t px-2 font-medium outline-none select-none data-highlighted:bg-muted"
                    >
                      <Plus className="size-4 shrink-0" aria-hidden />
                      <span className="truncate">{t("stock.picker.create", { name: row.name })}</span>
                    </Combobox.Item>
                  ) : (
                    <Combobox.Item
                      key={rowKey(row)}
                      value={row}
                      className="flex min-h-11 cursor-default items-center gap-2 rounded-md px-2 outline-none select-none data-highlighted:bg-muted"
                    >
                      <Combobox.ItemIndicator className="shrink-0">
                        <Check className="size-4" aria-hidden />
                      </Combobox.ItemIndicator>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate">{row.part.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {[
                            inStock(t, row.part, branchCode),
                            row.part.category === undefined || row.part.category === null
                              ? null
                              : i18n.language.startsWith("en")
                                ? row.part.category.labelEn
                                : row.part.category.labelFr,
                          ]
                            .filter((part) => part !== null)
                            .join(" · ")}
                        </span>
                      </span>
                    </Combobox.Item>
                  )
                }
              </Combobox.List>
            </Combobox.Popup>
          </Combobox.Positioner>
        </Combobox.Portal>
      </Combobox.Root>

      {creating !== undefined && (
        <CreatePartForm
          initialName={creating}
          client={client}
          onCreated={(part) => {
            onChange(part);
            setQuery("");
          }}
          onDismiss={() => setCreating(undefined)}
        />
      )}
    </>
  );
}
