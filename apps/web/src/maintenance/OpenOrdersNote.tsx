import { useTranslation } from "react-i18next";
import { recordNumberText } from "@/lib/record-number.js";
import { ALL_BRANCHES } from "../shell/branch-context.js";
import { Note } from "../vehicle/parts.js";
import { useWorkOrders } from "./useMaintenance.js";

/** Names the repairs still open on a vehicle, so nobody plans one twice or believes the last one is done. */
export function OpenOrdersNote({
  assetId,
  except,
  message,
}: {
  assetId: string;
  /** The repair the form is about. */
  except?: string | undefined;
  message: "maintenance.create.alreadyOpen" | "maintenance.close.stillOpen";
}) {
  const { t, i18n } = useTranslation();
  const { data } = useWorkOrders({ assetId, open: true, branchId: ALL_BRANCHES });
  const open = (data?.pages.flatMap((page) => page.items) ?? []).filter(
    (order) => order.asset.id === assetId && order.id !== except,
  );
  if (open.length === 0) return null;
  const orders = open.map((order) => `${recordNumberText(t, "work_order", order.number)} (${order.description})`);
  return (
    <Note tone="warning">
      {t(message, {
        orders: new Intl.ListFormat(i18n.resolvedLanguage, { type: "unit", style: "short" }).format(orders),
      })}
    </Note>
  );
}
