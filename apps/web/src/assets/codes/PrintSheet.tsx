import { createPortal } from "react-dom";
import type { AssetCode } from "@routiq/contracts";
import { VehicleLabel } from "./VehicleLabel.js";

export const LABELS_PER_PAGE = 12;

/**
 * While this is on the page, printing gives A4 sheets of labels and nothing of
 * the app, whether from our button or the browser's own menu. The rules live
 * here because an `@page` size in the shared stylesheet would apply to every page.
 * A document printed from the same page (`#print-root`) goes to paper instead of the labels.
 */
const PRINT_RULES = `@media print {
  @page { size: A4; margin: 0; }
  html, body { background: none !important; }
  body > :not([data-print-sheet]):not(#print-root) { display: none !important; }
}`;

export function PrintSheet({ vehicles }: { vehicles: readonly AssetCode[] }) {
  const pages: AssetCode[][] = [];
  for (let start = 0; start < vehicles.length; start += LABELS_PER_PAGE) {
    pages.push(vehicles.slice(start, start + LABELS_PER_PAGE));
  }
  return createPortal(
    <div data-print-sheet="" aria-hidden className="hidden print:block">
      <style>{PRINT_RULES}</style>
      {pages.map((page) => (
        // 1 mm short of A4: a page rounded up past the paper prints a blank one after it.
        <div
          key={page[0]?.id}
          className="grid h-[296mm] w-[210mm] grid-cols-3 grid-rows-4 break-after-page p-[10mm] last:break-after-auto"
        >
          {page.map((vehicle) => (
            <div key={vehicle.id} className="-mr-px -mb-px overflow-hidden border border-dashed border-muted-foreground">
              <VehicleLabel vehicle={vehicle} />
            </div>
          ))}
        </div>
      ))}
    </div>,
    document.body,
  );
}
