import type { AriaAttributes, ReactNode, Ref } from "react"

import { cn } from "@/lib/utils"

export interface SegmentedOption<V extends string = string> {
  value: V
  label: ReactNode
  /** The language of a label that keeps its own, whatever the app is in. */
  lang?: string | undefined
}

export interface SegmentedChoiceProps<V extends string> {
  /** Groups the radios; unique on the page. */
  name: string
  options: readonly SegmentedOption<V>[]
  value: V | undefined
  onPick: (value: V) => void
  /** One under the other, for labels too long for one row. */
  stacked?: boolean | undefined
  disabled?: boolean | undefined
  /** On the first radio, where a label and a refused field send focus. */
  firstId?: string | undefined
  firstRef?: Ref<HTMLInputElement> | undefined
  onBlur?: (() => void) | undefined
  aria?: Pick<AriaAttributes, "aria-required" | "aria-invalid" | "aria-describedby"> | undefined
}

/**
 * Two to four answers side by side, the chosen one filled: one look for a
 * form's choice and for a setting. The caller names the group around it.
 */
export function SegmentedChoice<V extends string>({
  name,
  options,
  value,
  onPick,
  stacked = false,
  disabled,
  firstId,
  firstRef,
  onBlur,
  aria,
}: SegmentedChoiceProps<V>) {
  return (
    <div
      data-slot="choice-segmented"
      className={cn(
        "grid overflow-hidden rounded-lg border border-input",
        stacked ? "grid-flow-row" : "auto-cols-fr grid-flow-col",
      )}
    >
      {options.map((option, index) => (
        <label
          key={option.value}
          lang={option.lang}
          className={cn(
            "flex min-h-11 cursor-pointer items-center gap-2 px-3 text-sm transition-colors [&_svg]:size-4 [&_svg]:shrink-0",
            stacked
              ? "py-2 text-left not-first:border-t not-first:border-input"
              : "justify-center text-center not-first:border-l not-first:border-input",
            "has-checked:bg-primary has-checked:font-medium has-checked:text-primary-foreground",
            "has-focus-visible:ring-3 has-focus-visible:ring-ring/50 has-focus-visible:ring-inset",
            disabled && "cursor-not-allowed opacity-50",
          )}
        >
          <input
            type="radio"
            className="sr-only"
            id={index === 0 ? firstId : undefined}
            ref={index === 0 ? firstRef : undefined}
            name={name}
            value={option.value}
            checked={value === option.value}
            disabled={disabled}
            onChange={() => onPick(option.value)}
            onBlur={onBlur}
            {...aria}
          />
          {option.label}
        </label>
      ))}
    </div>
  )
}
