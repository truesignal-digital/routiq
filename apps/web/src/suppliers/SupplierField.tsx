import type { SupplierKind } from "@routiq/contracts";
import { FieldFrame, useKitField, type KitFieldProps } from "@/components/form/field.js";
import { kitField } from "@/components/form/form-layout.js";
import type { CommandClient } from "../commands/instance.js";
import { SupplierPicker, type PickedSupplier } from "./SupplierPicker.js";

export interface SupplierFieldProps extends KitFieldProps {
  /** The kind a supplier created from the field starts with. */
  defaultKind?: SupplierKind | undefined;
  /** The supplier the form opened with: its name shows before any search. */
  selected?: PickedSupplier | undefined;
  client?: CommandClient | undefined;
}

/**
 * The field kit's supplier: the form value is the supplier's id, found by
 * name on the server and created in place when missing (ADR-0016).
 */
export const SupplierField = kitField(function SupplierField({
  name,
  label,
  help,
  placeholder,
  disabled,
  defaultKind,
  selected,
  client,
}: SupplierFieldProps) {
  const { field, frame, describedBy, required, error } = useKitField(name, help);
  return (
    <FieldFrame label={label} help={help} frame={frame}>
      <SupplierPicker
        id={frame.id}
        triggerRef={field.ref}
        value={typeof field.value === "string" && field.value !== "" ? field.value : undefined}
        selected={selected}
        onChange={(supplier) => field.onChange(supplier?.id)}
        onBlur={field.onBlur}
        defaultKind={defaultKind}
        placeholder={placeholder}
        disabled={disabled}
        required={required}
        invalid={error !== undefined}
        describedBy={describedBy}
        client={client}
      />
    </FieldFrame>
  );
}, "supplier");
