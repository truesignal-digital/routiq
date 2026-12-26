import { legEndpoint, type LegEndpoint } from "@routiq/contracts";
import { FieldFrame, useKitField, type KitFieldProps } from "@/components/form/field.js";
import { kitField } from "@/components/form/form-layout.js";
import { PlaceEndpointField } from "./PlaceEndpointField.js";

const NAME_MAX = 120;

/** Where a trip starts or ends, typed or picked from the known places. Emptied, it is no place at all. */
export const PlaceField = kitField(function PlaceField({ name, label, help, disabled = false }: KitFieldProps) {
  const { field, frame, describedBy, required, error } = useKitField(name, help);
  const chosen = legEndpoint.safeParse(field.value);
  return (
    <FieldFrame label={label} help={help} frame={frame}>
      <PlaceEndpointField
        id={frame.id}
        placeOnly
        disabled={disabled}
        {...(chosen.success ? { value: chosen.data } : {})}
        onChange={(place) => field.onChange(named(place) ? place : undefined)}
        inputProps={{
          ref: field.ref,
          name: field.name,
          onBlur: field.onBlur,
          maxLength: NAME_MAX,
          "aria-required": required || undefined,
          "aria-invalid": error !== undefined,
          "aria-describedby": describedBy,
        }}
      />
    </FieldFrame>
  );
}, "text");

function named(place: LegEndpoint): boolean {
  return (place.kind === "place" ? place.name : place.text).trim() !== "";
}
