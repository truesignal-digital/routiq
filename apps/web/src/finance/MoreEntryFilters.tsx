import { SlidersHorizontal } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useIsMobile } from "@/hooks/use-mobile";

/**
 * The filters few people use, behind one button. On a phone the list already
 * keeps every filter in its own sheet, so they stand there as they are.
 */
export function MoreEntryFilters({
  direction,
  onDirection,
  books,
  onBooks,
}: {
  direction: string;
  onDirection: (direction: string) => void;
  books: boolean;
  /** Left out for a role that does not read the books. */
  onBooks?: ((books: boolean) => void) | undefined;
}) {
  const { t } = useTranslation();
  const id = useId();
  const isMobile = useIsMobile();
  const options = [
    { value: "EXPENSE", label: t("finance.record.expenseLabel") },
    { value: "REVENUE", label: t("finance.record.revenueLabel") },
  ];
  const active = (direction === "" ? 0 : 1) + (books ? 1 : 0);

  const fields = (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>{t("finance.entries.detail.direction")}</Label>
        <Select items={options} value={direction === "" ? null : direction} onValueChange={(next) => onDirection(next ?? "")}>
          <SelectTrigger id={id} className="w-full">
            <SelectValue placeholder={t("dataTable.filterAll")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={null}>{t("dataTable.filterAll")}</SelectItem>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {onBooks !== undefined && (
        <label className="flex min-h-11 w-fit items-center gap-2 text-sm">
          <Checkbox checked={books} onCheckedChange={onBooks} />
          {t("finance.entries.events.booksView")}
        </label>
      )}
    </div>
  );
  if (isMobile) return fields;

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button type="button" variant={active > 0 ? "secondary" : "outline"} size="desktop-sm">
            <SlidersHorizontal aria-hidden />
            {t("dataTable.filters", { count: active })}
          </Button>
        }
      />
      <PopoverContent align="start">{fields}</PopoverContent>
    </Popover>
  );
}
