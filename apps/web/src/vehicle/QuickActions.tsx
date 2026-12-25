import { useTranslation } from "react-i18next";
import { LayoutGrid } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { actionDef, actionTarget, quickActions } from "./actions.js";
import { useVehicle } from "./context.js";
import { useStepLabel } from "./parts.js";

/**
 * What this role can start on the truck, on a phone: its three most frequent
 * actions, then the rest. On a computer the same actions sit in the header.
 */
export function QuickActions() {
  const { t } = useTranslation();
  const stepLabel = useStepLabel();
  const isMobile = useIsMobile();
  const { viewer, facts, availability, runAction, openAllActions } = useVehicle();
  if (!isMobile) return null;

  return (
    <div role="toolbar" aria-label={t("vehicle.bar.label")} className="grid grid-cols-2 gap-2">
      {quickActions(facts, viewer).map((key) => {
        const Icon = actionDef(key).icon;
        return (
          <Button
            key={key}
            variant="outline"
            className="h-auto min-h-11 justify-start whitespace-normal text-left leading-tight"
            onClick={() => runAction(key)}
          >
            <Icon aria-hidden />
            {stepLabel({ key, record: actionTarget(availability(key)) })}
          </Button>
        );
      })}
      <Button
        variant="outline"
        className="h-auto min-h-11 justify-start whitespace-normal text-left leading-tight"
        onClick={openAllActions}
      >
        <LayoutGrid aria-hidden />
        {t("vehicle.bar.more")}
      </Button>
    </div>
  );
}
