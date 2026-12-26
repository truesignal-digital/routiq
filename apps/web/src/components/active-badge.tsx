import { CircleCheck, CirclePause } from "lucide-react"
import { StatusBadge } from "@/components/status-badge.js"

/** In use or not, in the list's own words: a normal record says so too (daily-use.md, Lists 4). */
export function ActiveBadge({ active, label }: { active: boolean; label: string }) {
  return (
    <StatusBadge tone={active ? "success" : "neutral"} icon={active ? CircleCheck : CirclePause}>
      {label}
    </StatusBadge>
  )
}
