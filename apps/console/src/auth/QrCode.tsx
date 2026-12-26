import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { encode } from "uqr";

/** Black on white in both themes, with the four-module margin scanners need. */
export function QrCode({ value }: { value: string }) {
  const { t } = useTranslation();
  const { size, path } = useMemo(() => {
    const { data, size } = encode(value, { ecc: "M", border: 4 });
    const path = data
      .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : "")))
      .join("");
    return { size, path };
  }, [value]);
  return (
    <svg
      role="img"
      aria-label={t("setup.qr")}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="mx-auto w-full max-w-60 rounded-lg border bg-white fill-black"
    >
      <path d={path} />
    </svg>
  );
}
