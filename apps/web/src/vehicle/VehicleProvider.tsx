import { useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { AssetDetail } from "@routiq/contracts";
import { canViewActivities } from "@/activities/permissions.js";
import type { MeContext } from "@/auth/me.js";
import { useCategories } from "@/categories/useCategories.js";
import { canViewDocuments } from "@/documents/permissions.js";
import { canReadFinance, canReadFinanceEntries } from "@/finance/permissions.js";
import { canSeeWorkOrderCosts, canSeeWorkOrderEstimate, canViewMaintenance } from "@/maintenance/permissions.js";
import { actionAvailability, actionDef, actionPermitted, type VehicleFacts } from "./actions.js";
import { AllActionsSheet } from "./AllActionsSheet.js";
import { VehicleCtx, type VehicleContextValue } from "./context.js";
import { viewerOf, type VehicleActionKey } from "./model.js";
import { usePanelControls } from "./usePanelControls.js";
import { useAssetAttention, useVehicleRefresh } from "./useVehicle.js";
import { tabPath } from "./VehicleTabsNav.js";

/**
 * One vehicle and everything its records' panel needs to know about it, for
 * the vehicle's own page and for a list that opens a record over itself.
 */
export function VehicleProvider({ asset, me, children }: { asset: AssetDetail; me: MeContext; children: ReactNode }) {
  const navigate = useNavigate();
  const viewer = useMemo(() => viewerOf(me, asset), [me, asset]);
  const modules = me.enabledModules;
  const gates = {
    maintenance: canViewMaintenance(modules),
    money: canReadFinance(me.role, modules),
    entries: canReadFinanceEntries(me.role, modules),
    workOrderEstimate: canSeeWorkOrderEstimate(me.role),
    workOrderCosts: canSeeWorkOrderCosts(me.role, modules),
    trips: canViewActivities(modules),
    documents: canViewDocuments(me.role, modules),
  };
  const attentionQuery = useAssetAttention(asset.id);
  const attention = attentionQuery.data?.items ?? [];
  const revenuePermitted = actionPermitted(actionDef("record-revenue"), viewer);
  const revenueCategories = useCategories("REVENUE_CATEGORY", revenuePermitted);
  const facts: VehicleFacts = {
    asset,
    attention,
    revenueCategoryCount: revenueCategories.data?.length,
  };
  const panel = usePanelControls(asset.id);
  const refresh = useVehicleRefresh(asset.id);
  const [allOpen, setAllOpen] = useState(false);

  const availability = (key: VehicleActionKey) => actionAvailability(key, facts, viewer);

  const runAction = (key: VehicleActionKey) => {
    const def = actionDef(key);
    const available = availability(key);
    setAllOpen(false);
    if (!actionPermitted(def, viewer) || available.state === "locked") return;
    const target = available.target;
    switch (def.open) {
      case "form":
        panel.openStep(target === undefined ? { key } : { key, record: target });
        return;
      case "record-form":
        if (target !== undefined) panel.openStep({ key, record: target });
        return;
      case "record":
        if (target !== undefined) panel.openRecord(target);
        return;
      case "navigate":
        if (key === "start-trip") {
          void navigate({ to: "/activities/record", search: { assetId: asset.id } });
        } else {
          // A reversal starts from the entry: the posted entries are in Money.
          void navigate({ to: tabPath(asset.id, "money") });
        }
        return;
    }
  };

  const value: VehicleContextValue = {
    asset,
    me,
    viewer,
    attention,
    attentionStatus: attentionQuery.status,
    facts,
    gates,
    can: (key) => actionPermitted(actionDef(key), viewer),
    availability,
    runAction,
    openAllActions: () => setAllOpen(true),
    panel,
    refresh,
    pinnedLabel: [asset.assetCode, asset.registrationNumber, asset.branch.name]
      .filter((part): part is string => part !== null && part !== "")
      .join(" · "),
  };

  return (
    <VehicleCtx.Provider value={value}>
      {children}
      <AllActionsSheet open={allOpen} onOpenChange={setAllOpen} />
    </VehicleCtx.Provider>
  );
}
