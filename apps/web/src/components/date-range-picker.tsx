import { useState } from "react"
import { useTranslation } from "react-i18next"

import { useWorkspaceMonth } from "@/auth/workspace-day.js"
import { Button } from "@/components/ui/button"
import { Calendar, type CalendarDateRange } from "@/components/ui/calendar"
import { Input } from "@/components/ui/input"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { formatDate } from "@/lib/format.js"
import { monthsWindow, shiftMonth } from "@/lib/months.js"

export interface DateRangePickerProps {
  fromValue?: string | undefined
  toValue?: string | undefined
  /** Both days at once, `""` for one not picked: two changes in a row would each forget the other. */
  onChange: (from: string, to: string) => void
}

function parseIsoDate(value: string | undefined) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "")
  if (match === null) return undefined
  const [, year, month, day] = match
  const date = new Date(Number(year), Number(month) - 1, Number(day))
  return Number.isNaN(date.getTime()) ? undefined : date
}

function toIsoDate(date: Date | undefined) {
  if (date === undefined) return ""
  const year = String(date.getFullYear()).padStart(4, "0")
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

/** The days people ask for most, then the calendar for any others: the same on every list with dates. */
function DateRangePicker({
  fromValue,
  toValue,
  onChange,
}: DateRangePickerProps) {
  const { t, i18n } = useTranslation()
  const thisMonth = useWorkspaceMonth()
  const lastMonth = shiftMonth(thisMonth, -1)
  const [open, setOpen] = useState(false)
  const periods = [
    { key: "all", label: t("dataTable.periods.all"), from: "", to: "" },
    { key: "month", label: t("dataTable.periods.month"), ...monthsWindow(thisMonth) },
    { key: "lastMonth", label: t("dataTable.periods.lastMonth"), ...monthsWindow(lastMonth) },
    { key: "year", label: t("dataTable.periods.year"), ...monthsWindow(lastMonth, 12) },
  ]
  const language = i18n.resolvedLanguage ?? i18n.language
  const from = parseIsoDate(fromValue)
  const to = parseIsoDate(toValue)
  const selected: CalendarDateRange = {
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  }
  const fromLabel = t("activities.filters.from")
  const toLabel = t("activities.filters.to")

  function displayValue(value: string | undefined) {
    const date = parseIsoDate(value)
    return date === undefined ? "" : formatDate(date, language, "short")
  }

  function changeRange(range: CalendarDateRange | undefined) {
    onChange(toIsoDate(range?.from), toIsoDate(range?.to))
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        nativeButton={false}
        render={
          <div
            role="button"
            tabIndex={0}
            aria-label={`${fromLabel} – ${toLabel}`}
            className="flex h-11 min-w-56 cursor-pointer items-center gap-1 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50 desktop:h-8"
          />
        }
      >
        <Input
          readOnly
          tabIndex={-1}
          value={displayValue(fromValue)}
          placeholder={fromLabel}
          aria-label={fromLabel}
          className="pointer-events-none min-w-0 desktop:h-8"
        />
        <Input
          readOnly
          tabIndex={-1}
          value={displayValue(toValue)}
          placeholder={toLabel}
          aria-label={toLabel}
          className="pointer-events-none min-w-0 desktop:h-8"
        />
      </PopoverTrigger>

      <PopoverContent align="start" className="w-auto gap-0 p-0">
        <div className="flex max-w-[22rem] flex-wrap gap-2 border-b p-3">
          {periods.map(({ key, label, from: first, to: last }) => {
            const chosen = (fromValue ?? "") === first && (toValue ?? "") === last
            return (
              <Button
                key={key}
                type="button"
                variant={chosen ? "secondary" : "outline"}
                size="desktop-sm"
                aria-pressed={chosen}
                onClick={() => {
                  onChange(first, last)
                  setOpen(false)
                }}
              >
                {label}
              </Button>
            )
          })}
        </div>
        <Calendar
          mode="range"
          selected={selected}
          onSelect={changeRange}
        />
      </PopoverContent>
    </Popover>
  )
}

export { DateRangePicker }
