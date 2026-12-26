import { useId, useMemo, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { ArrowLeft, ChevronsUpDown, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { RegisterSupplierV2Payload, SupplierKind, SupplierTypeChoice } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useMeContext } from "../auth/me.js";
import { useCategories } from "../categories/useCategories.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { errorMessage } from "../lib/error-message.js";
import { localizedLabel } from "../lib/format.js";
import { useDebounce } from "../lib/useDebounce.js";
import { canRegisterSuppliers } from "./permissions.js";
import { SupplierTypePicker } from "./SupplierTypeField.js";
import { useSupplierRefresh } from "./useSupplierRefresh.js";
import { useSuppliers } from "./useSuppliers.js";

/** A supplier as the picker hands it back: the id the command sends, the name the trigger shows. */
export interface PickedSupplier {
  id: string;
  displayName: string;
}

export interface SupplierPickerProps {
  id?: string | undefined;
  triggerRef?: Ref<HTMLButtonElement> | undefined;
  /** The picked supplier's id, or undefined for none. */
  value: string | undefined;
  /** The supplier the form opened with, whose name no search has brought yet. */
  selected?: PickedSupplier | undefined;
  onChange: (supplier: PickedSupplier | undefined) => void;
  onBlur?: (() => void) | undefined;
  /** The type a supplier created from here starts with: a fuel station on the fuel form. */
  defaultKind?: SupplierKind | undefined;
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  required?: boolean | undefined;
  invalid?: boolean | undefined;
  describedBy?: string | undefined;
  /** Names the trigger when no label element points at it. */
  ariaLabel?: string | undefined;
  client?: CommandClient | undefined;
}

const SEARCH_DELAY_MS = 250;

/**
 * A supplier from the list (ADR-0016), found by typing part of its name: each
 * search asks `GET /v1/suppliers?q=`, because the list is the whole company's
 * and grows with every garage and station. A missing one is created in place
 * ("Create supplier «typed»"), with the name already typed and a type to
 * choose, and comes back picked: the form behind it never closes.
 */
export function SupplierPicker({
  id,
  triggerRef,
  value,
  selected,
  onChange,
  onBlur,
  defaultKind = "GARAGE",
  placeholder,
  disabled = false,
  required = false,
  invalid = false,
  describedBy,
  ariaLabel,
  client = commandClient,
}: SupplierPickerProps) {
  const { t, i18n } = useTranslation();
  const me = useMeContext();
  // role-config: every role that records an expense may add a supplier.
  const canCreate = canRegisterSuppliers(me?.role);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"list" | "create">("list");
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<PickedSupplier>();
  const q = useDebounce(search.trim(), SEARCH_DELAY_MS);
  const suppliers = useSuppliers(q === "" ? {} : { q }, open);
  const matches = useMemo(() => suppliers.data?.pages[0]?.items ?? [], [suppliers.data]);

  // The name on the trigger: the one picked here or opened with, or the row the search holds.
  const selectedName =
    value === undefined
      ? undefined
      : [picked, selected, ...matches].find((supplier) => supplier?.id === value)?.displayName;

  function pick(supplier: PickedSupplier) {
    setPicked(supplier);
    onChange(supplier);
    close();
  }

  function close() {
    setOpen(false);
    setStep("list");
    setSearch("");
    onBlur?.();
  }

  const typed = search.trim();

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else close();
      }}
    >
      <PopoverTrigger
        render={
          <Button
            ref={triggerRef}
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded={open}
            disabled={disabled}
            aria-required={required || undefined}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            aria-label={ariaLabel}
            className={cn("w-full justify-between font-normal", selectedName === undefined && "text-muted-foreground")}
          />
        }
      >
        <span className="truncate">{selectedName ?? placeholder ?? t("suppliers.picker.placeholder")}</span>
        <ChevronsUpDown className="size-4 shrink-0 opacity-50" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--anchor-width) min-w-72 gap-1 p-1">
        {step === "create" ? (
          <CreateSupplierStep
            initialName={typed}
            defaultKind={defaultKind}
            client={client}
            onBack={() => setStep("list")}
            onCreated={pick}
          />
        ) : (
          <>
            <Input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                // The picker sits inside a form: Enter must not send it.
                if (event.key === "Enter") event.preventDefault();
              }}
              placeholder={t("suppliers.picker.search")}
              aria-label={t("suppliers.picker.search")}
            />
            {suppliers.isPending ? (
              <p className="px-2 py-3 text-sm text-muted-foreground">{t("suppliers.picker.loading")}</p>
            ) : suppliers.isError ? (
              <p role="alert" className="px-2 py-3 text-sm text-destructive">
                {t("suppliers.picker.loadFailed")}
              </p>
            ) : matches.length === 0 ? (
              <p className="px-2 py-3 text-sm text-muted-foreground">{t("suppliers.picker.empty")}</p>
            ) : (
              <ul role="listbox" aria-label={t("suppliers.title")} className="max-h-64 overflow-y-auto">
                {matches.map((supplier) => (
                  <li key={supplier.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={supplier.id === value}
                      onClick={() => pick({ id: supplier.id, displayName: supplier.displayName })}
                      className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-sm hover:bg-muted aria-selected:bg-muted"
                    >
                      <span className="truncate">{supplier.displayName}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {localizedLabel(supplier.type, i18n.language)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {value !== undefined && (
              <Button
                type="button"
                variant="ghost"
                className="justify-start"
                onClick={() => {
                  setPicked(undefined);
                  onChange(undefined);
                  close();
                }}
              >
                {t("suppliers.picker.clear")}
              </Button>
            )}
            {canCreate && (
              <Button type="button" variant="ghost" className="justify-start border-t" onClick={() => setStep("create")}>
                <Plus className="size-4" aria-hidden />
                <span className="truncate">
                  {typed === "" ? t("suppliers.picker.createEmpty") : t("suppliers.picker.create", { name: typed })}
                </span>
              </Button>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The small creation step: the name typed in the search and a type. It sends
 * register-supplier with a client id, so a retry replays the same supplier.
 */
function CreateSupplierStep({
  initialName,
  defaultKind,
  client,
  onBack,
  onCreated,
}: {
  initialName: string;
  defaultKind: SupplierKind;
  client: CommandClient;
  onBack: () => void;
  onCreated: (supplier: PickedSupplier) => void;
}) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const refresh = useSupplierRefresh();
  const typeId = useId();
  const types = useCategories("SUPPLIER_TYPE").data;
  const [name, setName] = useState(initialName);
  const [chosen, setChosen] = useState<{ type: SupplierTypeChoice | undefined }>();
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  const [supplierId] = useState(() => crypto.randomUUID());
  const intent = useRef<CommandIntent<RegisterSupplierV2Payload> | undefined>(undefined);
  const displayName = name.trim();
  // A company may have retired the type this form suggests; then there is none to start from.
  const suggested = types === undefined || types.some((type) => type.code === defaultKind) ? { code: defaultKind } : undefined;
  const type = chosen === undefined ? suggested : chosen.type;

  async function create() {
    if (displayName === "" || type === undefined || sending) return;
    setSending(true);
    setError(undefined);
    intent.current ??= createCommandIntent<RegisterSupplierV2Payload>(client, "register-supplier", 2);
    const result = await intent.current.submit({ supplierId, displayName, type });
    setSending(false);
    if (!result.ok) {
      setError(result.code);
      return;
    }
    await refresh();
    onCreated({ id: supplierId, displayName });
  }

  const onEnter = (event: KeyboardEvent) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void create();
  };

  return (
    <div className="flex flex-col gap-3 p-1" data-slot="supplier-create-step">
      <div className="flex items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t("suppliers.picker.back")}
          onClick={onBack}
        >
          <ArrowLeft aria-hidden />
        </Button>
        <span className="text-sm font-semibold">{label("register-supplier")}</span>
      </div>
      <label className="flex flex-col gap-1.5 text-[13px] font-semibold">
        {t("suppliers.fields.displayName")}
        <Input
          value={name}
          maxLength={160}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={onEnter}
          className="font-normal"
        />
      </label>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={typeId} className="text-[13px] font-semibold">
          {t("suppliers.fields.kind")}
        </label>
        <SupplierTypePicker id={typeId} value={type} onChange={(next) => setChosen({ type: next })} required />
      </div>
      {error !== undefined && (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage(i18n, error)}
        </p>
      )}
      <Button type="button" disabled={displayName === "" || type === undefined || sending} onClick={() => void create()}>
        {label("register-supplier", sending ? "submitting" : "submit")}
      </Button>
    </div>
  );
}
