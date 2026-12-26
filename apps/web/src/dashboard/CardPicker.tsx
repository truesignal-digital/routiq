import { useTranslation } from "react-i18next";
import type { DashboardCard } from "@routiq/contracts";
import { FormDialog, FormDialogFooter, FormDialogHeader } from "@/components/command-form.js";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CardPreview } from "./CardPreview.js";

/** Every card this person may have, ticked when it is on their Dashboard. A tick saves on its own. */
export function CardPicker({
  offered,
  shown,
  cardName,
  onAdd,
  onRemove,
  onStandard,
  onClose,
}: {
  offered: readonly DashboardCard[];
  shown: readonly DashboardCard[];
  cardName: (card: DashboardCard) => string;
  onAdd: (card: DashboardCard) => void;
  onRemove: (card: DashboardCard) => void;
  /** Undefined on the standard Dashboard: there is nothing to go back to. */
  onStandard: (() => void) | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <FormDialog onClose={onClose}>
      <FormDialogHeader title={t("dashboard.board.customize")} description={t("dashboard.board.customizeHint")} />
      <ul data-slot="card-picker" className="min-h-0 flex-1 divide-y overflow-y-auto">
        {offered.map((card) => (
          <li key={card}>
            <label className="flex min-h-20 cursor-pointer items-center gap-4 px-4 py-3 text-sm hover:bg-muted/50">
              <CardPreview card={card} />
              <span className="min-w-0 flex-1">
                <span id={`card-name-${card}`} className="block font-medium">
                  {cardName(card)}
                </span>
                <span id={`card-about-${card}`} className="block text-muted-foreground">
                  {t(`dashboard.cards.${card}.description`)}
                </span>
              </span>
              <Checkbox
                aria-labelledby={`card-name-${card}`}
                aria-describedby={`card-about-${card}`}
                checked={shown.includes(card)}
                onCheckedChange={(checked) => (checked ? onAdd(card) : onRemove(card))}
                className="size-5"
              />
            </label>
          </li>
        ))}
      </ul>
      <FormDialogFooter>
        {onStandard !== undefined && (
          <Button variant="ghost" className="mr-auto" onClick={onStandard}>
            {t("dashboard.board.standard")}
          </Button>
        )}
        <Button onClick={onClose}>{t("dashboard.board.done")}</Button>
      </FormDialogFooter>
    </FormDialog>
  );
}
