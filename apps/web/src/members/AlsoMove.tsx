import type { ReactNode } from "react";
import { useController } from "react-hook-form";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";

/**
 * One ticked choice under a branch change: move the other half of the person
 * too, their staff record or their app access. Bound to the form's `alsoMove`;
 * `children` ask what a ticked choice still needs.
 */
export function AlsoMove({ label, children }: { label: string; children?: ReactNode }) {
  const { field } = useController({ name: "alsoMove" });
  return (
    <div data-slot="also-move" className="rounded-lg border border-input px-3">
      <Label className="flex min-h-11 cursor-pointer items-center gap-3 py-2 text-sm font-normal">
        <Checkbox checked={field.value === true} onCheckedChange={(checked) => field.onChange(checked === true)} />
        <span className="min-w-0">{label}</span>
      </Label>
      {field.value === true && Boolean(children) && <div className="pt-1 pb-3">{children}</div>}
    </div>
  );
}
