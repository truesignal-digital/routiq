import type { LucideIcon } from "lucide-react";
import { Ellipsis } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface RecordPanelMenuItem {
  key: string;
  label: string;
  icon?: LucideIcon | undefined;
  destructive?: boolean | undefined;
  onSelect: () => void;
}

/**
 * "More actions" at the end of a record panel's footer. What undoes or drops
 * the record waits here: it is rarely wanted, and never the next step.
 */
export function RecordPanelMenu({ items }: { items: readonly RecordPanelMenuItem[] }) {
  const { t } = useTranslation();
  if (items.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button type="button" variant="outline" className="flex-1 sm:flex-none desktop:h-9" />}
      >
        <Ellipsis aria-hidden />
        {t("vehicle.panel.moreActions")}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {items.map(({ key, label, icon: Icon, destructive, onSelect }) => (
          <DropdownMenuItem
            key={key}
            className="py-1.5"
            variant={destructive === true ? "destructive" : "default"}
            onClick={onSelect}
          >
            {Icon !== undefined && <Icon className={destructive === true ? undefined : "text-muted-foreground"} aria-hidden />}
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
