import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { encode } from "uqr";
import type { AssetCode } from "@routiq/contracts";
import { cn } from "@/lib/utils";

/** Q still reads with a quarter of the code dirty or scratched; 4 modules is the blank edge scanners need. */
const DRAWING = { ecc: "Q", border: 4 } as const;

/**
 * What goes on the vehicle: the QR code, its number to type when the code does
 * not scan, and the plate. Every size follows the label's own width, so the
 * one on screen is the one on paper. Black on white in dark mode too: phones
 * miss inverted codes.
 */
export function VehicleLabel({ vehicle, className }: { vehicle: AssetCode; className?: string }) {
  const { t } = useTranslation();
  const { size, path } = useMemo(() => drawing(vehicle.address), [vehicle.address]);
  return (
    <div className={cn("@container bg-white text-black", className)} data-slot="vehicle-label">
      <div className="flex flex-col items-center pt-[3cqw] pb-[4cqw] text-center">
        <svg
          viewBox={`0 0 ${size} ${size}`}
          className="w-[68cqw]"
          shapeRendering="crispEdges"
          role="img"
          aria-label={t("assets.codes.image", { code: vehicle.assetCode })}
        >
          <path d={path} className="fill-current" />
        </svg>
        <p className={cn("w-full px-[4cqw] leading-tight font-bold break-words", codeSize(vehicle.assetCode))}>
          {vehicle.assetCode}
        </p>
        {vehicle.registrationNumber !== null && (
          <p className="w-full px-[4cqw] text-[7.5cqw] leading-snug font-semibold break-words">{vehicle.registrationNumber}</p>
        )}
        <p className="mt-[1.5cqw] w-full px-[4cqw] text-[4.2cqw] leading-snug">{t("assets.codes.scan")}</p>
      </div>
    </div>
  );
}

/** A vehicle code runs to 40 characters. */
function codeSize(code: string): string {
  if (code.length <= 10) return "text-[12cqw]";
  return code.length <= 16 ? "text-[7cqw]" : "text-[5cqw]";
}

/** One rectangle per run of dark modules. */
function drawing(address: string): { size: number; path: string } {
  const { data, size } = encode(address, DRAWING);
  let path = "";
  data.forEach((row, y) => {
    for (let x = 0; x < size; x += 1) {
      if (!row[x]) continue;
      const start = x;
      while (row[x + 1]) x += 1;
      path += `M${start} ${y}h${x + 1 - start}v1H${start}z`;
    }
  });
  return { size, path };
}
