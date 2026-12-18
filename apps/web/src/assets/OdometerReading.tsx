import { useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { z } from "zod";
import type { recordMeterReadingPayload } from "@routiq/contracts";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import type { SubmitResult } from "../commands/client.js";
import { canRecordReadings } from "./readings.js";
import { assetDetailQueryOptions } from "./useAssetDetail.js";

/** A whole, non-negative number of km, or undefined. */
function wholeKm(raw: string): number | undefined {
  if (raw.trim() === "") return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

type ReadingPayload = z.infer<typeof recordMeterReadingPayload>;

export interface OdometerReading {
  /** Whether this caller is asked for the odometer at all (a role the reading command refuses is not). */
  offered: boolean;
  /** The field, or nothing when not offered. */
  field: ReactNode;
  /** Empty, or a whole number of km: the form may be sent. */
  usable: boolean;
  /** The km typed, if any. */
  value: number | undefined;
  /**
   * Records the typed reading on the vehicle (`record-meter-reading`, after
   * the form's own command). Undefined when nothing was typed. One reading id
   * per opening, so a retry replays rather than recording it twice.
   */
  send(source: ReadingPayload["source"]): Promise<SubmitResult | undefined>;
}

/**
 * The odometer every form that touches a vehicle asks for (#755): optional,
 * with the vehicle's last reading under it, and a warning (never a refusal)
 * when the km typed are below it. A role that cannot record readings
 * (FINANCE, CASHIER) does not see it.
 */
export function useOdometerReading(
  assetId: string,
  { id, client = commandClient }: { id: string; client?: CommandClient | undefined },
): OdometerReading {
  const { t } = useTranslation();
  const me = useMeContext();
  const session = useActiveSession();
  const queryClient = useQueryClient();
  const offered = canRecordReadings(me?.role, me?.enabledModules);
  const detail = useQuery({
    ...assetDetailQueryOptions(session?.workspaceSlug, assetId),
    enabled: offered && assetId !== "" && session?.workspaceSlug !== undefined,
  });
  const lastReading = detail.data?.lastReading;
  const last = lastReading?.readingType === "ODOMETER" ? lastReading.value : undefined;

  const [raw, setRaw] = useState("");
  const [readingId] = useState(() => crypto.randomUUID());
  // Read when the form opened: the vehicle is in front of the reader then.
  const [observedAt] = useState(() => new Date().toISOString());
  const intent = useRef<CommandIntent<ReadingPayload> | undefined>(undefined);

  const value = offered ? wholeKm(raw) : undefined;
  const usable = !offered || raw.trim() === "" || value !== undefined;
  const lower = value !== undefined && last !== undefined && value < last;

  const field = offered ? (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{t("form.group.odometer")}</Label>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          inputMode="numeric"
          autoComplete="off"
          value={raw}
          aria-invalid={!usable || undefined}
          aria-describedby={last === undefined ? undefined : `${id}-help`}
          onChange={(event) => setRaw(event.target.value)}
        />
        <span className="text-sm text-muted-foreground">{t("form.units.km")}</span>
      </div>
      {last !== undefined && (
        <div id={`${id}-help`} className="flex flex-col gap-0.5 text-xs">
          <p className="text-muted-foreground">{t("form.reading.last", { readingType: "ODOMETER", value: last })}</p>
          {/* Warn, never refuse: the reading is saved and the server flags it too. */}
          {lower && <p className="text-warning-foreground">{t("warnings.METER_READING_DECREASED")}</p>}
        </div>
      )}
    </div>
  ) : null;

  return {
    offered,
    field,
    usable,
    value,
    async send(source) {
      if (value === undefined) return undefined;
      intent.current ??= createCommandIntent<ReadingPayload>(client, "record-meter-reading", 1);
      const result = await intent.current.submit({
        readingId,
        assetId,
        readingType: "ODOMETER",
        value,
        observedAt,
        source,
      });
      if (result.ok) {
        await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "asset", assetId] });
      }
      return result;
    },
  };
}
