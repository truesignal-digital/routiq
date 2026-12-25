import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { z } from "zod";
import type { CommandResult, recordMeterReadingPayload } from "@routiq/contracts";
import { canRecordReadings } from "../assets/readings.js";
import { assetDetailQueryOptions } from "../assets/useAssetDetail.js";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import type { CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { notifyCommandError } from "../lib/notify.js";

type ReadingPayload = z.infer<typeof recordMeterReadingPayload>;

/**
 * The vehicle a work-order form is about: whether it is off the road, its last
 * odometer, and the reading typed with the form. That reading goes after the
 * form's own command; a refused one is said and never undoes the repair.
 */
export function useWorkshopVehicle(assetId: string | undefined, client: CommandClient) {
  const { t } = useTranslation();
  const me = useMeContext();
  const session = useActiveSession();
  const queryClient = useQueryClient();
  const detail = useQuery({
    ...assetDetailQueryOptions(session?.workspaceSlug, assetId ?? ""),
    enabled: assetId !== undefined && session?.workspaceSlug !== undefined,
  });
  const last = detail.data?.lastReading;

  // One reading per opening, taken when the form opened: a retry replays it.
  const [reading] = useState(() => ({ readingId: crypto.randomUUID(), observedAt: new Date().toISOString() }));
  const [intent] = useState(() => createCommandIntent<ReadingPayload>(client, "record-meter-reading", 1));

  async function sendReading(
    vehicleId: string,
    value: number | undefined,
  ): Promise<{ warnings: CommandResult["warnings"]; extraLines: readonly string[] }> {
    const result =
      value === undefined
        ? undefined
        : await intent.submit({ ...reading, assetId: vehicleId, readingType: "ODOMETER", value, source: "WORK_ORDER" });
    await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "asset", vehicleId] });
    if (result === undefined) return { warnings: [], extraLines: [] };
    if (!result.ok) {
      notifyCommandError("maintenance", result.code);
      return { warnings: [], extraLines: [] };
    }
    return { warnings: result.outcome.warnings, extraLines: [t("vehicle.forms.fuel.readingSaved")] };
  }

  return {
    checking: detail.isLoading,
    offRoad: detail.data?.availability.state === "GROUNDED",
    // A role the reading command refuses (FINANCE, CASHIER) is not offered the field.
    withReading: canRecordReadings(me?.role, me?.enabledModules),
    lastOdometer: last?.readingType === "ODOMETER" ? last.value : undefined,
    sendReading,
  };
}
