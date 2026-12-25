import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { LayoutGrid, Truck } from "lucide-react";
import type { AssetDetail } from "@routiq/contracts";
import { RecordHeader } from "@/components/record-page.js";
import { Button } from "@/components/ui/button";
import { formatRelativeTime } from "@/lib/format.js";
import { OtherBranchNotice } from "@/shell/BranchScopeNotices.js";
import { actionDef, actionTarget, headerActions } from "../actions.js";
import { useVehicle } from "../context.js";
import { LinkButton, useStepLabel, withNodes } from "../parts.js";

/** "Mercedes-Benz Actros" — make and model, or nothing to repeat after the code. */
export function makeAndModel(asset: { manufacturer: string | null; model: string | null }): string {
  return [asset.manufacturer, asset.model].filter(Boolean).join(" ");
}

function Plate({ plate }: { plate: string }) {
  return (
    <span className="rounded-[5px] border border-foreground/25 px-1.5 text-xs leading-5 font-semibold tracking-wide text-foreground tabular-nums">
      {plate}
    </span>
  );
}

/**
 * The truck's record header (#662): code and make as the title, then only the
 * facts that are on file: plate, home, driver, last reading. The status block
 * under it says whether the truck can drive, so no badge says it again, and
 * Details names what is missing.
 */
export function VehicleHeader() {
  const { t } = useTranslation();
  const { asset, gates } = useVehicle();
  const name = makeAndModel(asset);

  return (
    <RecordHeader
      name={asset.assetCode}
      icon={<Truck aria-hidden />}
      title={
        <>
          <span className="tabular-nums">{asset.assetCode}</span>
          {name !== "" && (
            <>
              <span aria-hidden className="mx-1.5 font-normal text-muted-foreground/60">
                ·
              </span>
              {name}
            </>
          )}
        </>
      }
      facts={[
        asset.registrationNumber ? <Plate key="plate" plate={asset.registrationNumber} /> : null,
        t("vehicle.header.home", { branch: asset.branch.name }),
        asset.custodian === null ? null : <Driver key="driver" name={asset.custodian.displayName} />,
        gates.trips && asset.lastReading !== null ? <LastReading key="reading" reading={asset.lastReading} /> : null,
      ]}
      actions={<HeaderActions />}
    >
      <OtherBranchNotice branchCode={asset.branch.code} />
    </RecordHeader>
  );
}

function Driver({ name }: { name: string }): ReactNode {
  const { t } = useTranslation();
  return withNodes((slots) => t("vehicle.facts.custodian", slots), {
    name: <span className="font-medium text-foreground">{name}</span>,
  });
}

function LastReading({ reading }: { reading: NonNullable<AssetDetail["lastReading"]> }): ReactNode {
  const { t, i18n } = useTranslation();
  const { panel } = useVehicle();
  const { readingType, value, observedAt } = reading;
  return withNodes(
    (slots) =>
      t("vehicle.facts.reading", { ...slots, readingType, ago: formatRelativeTime(observedAt, i18n.language) }),
    {
      value: (
        <LinkButton onClick={() => panel.openRecord({ kind: "readings" })}>
          {t("vehicle.facts.readingValue", { readingType, value })}
        </LinkButton>
      ),
    },
  );
}

function HeaderActions() {
  const { t } = useTranslation();
  const stepLabel = useStepLabel();
  const { viewer, runAction, openAllActions, availability } = useVehicle();

  const keys = headerActions(viewer).filter((key) => availability(key).state === "enabled");
  return (
    <div className="hidden shrink-0 items-center gap-2 md:flex">
      {keys.map((key) => {
        const Icon = actionDef(key).icon;
        return (
          <Button key={key} variant="outline" className="desktop:h-9" onClick={() => runAction(key)}>
            <Icon aria-hidden />
            {stepLabel({ key, record: actionTarget(availability(key)) })}
          </Button>
        );
      })}
      <Button variant="outline" className="desktop:h-9" onClick={openAllActions}>
        <LayoutGrid aria-hidden />
        {t("vehicle.header.moreActions")}
      </Button>
    </div>
  );
}
