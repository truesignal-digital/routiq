import {
  Banknote,
  CircleCheck,
  CircleX,
  FileText,
  Flag,
  Gauge,
  Hourglass,
  Package,
  Receipt,
  Route,
  ShieldCheck,
  StickyNote,
  TriangleAlert,
  Undo2,
  UserRound,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { HistoryStoryState, VehicleHistoryKind, VehicleStory } from "@routiq/contracts";
import { cn } from "@/lib/utils.js";

type Tone = "neutral" | "critical" | "warning" | "blue" | "success";

const TONE_SQUARE: Record<Tone, string> = {
  neutral: "bg-muted text-muted-foreground",
  critical: "bg-destructive/10 text-destructive",
  warning: "bg-warning/15 text-warning-foreground",
  blue: "bg-info/10 text-info-foreground",
  success: "bg-success/15 text-success-foreground",
};

const TONE_TEXT: Record<Tone, string> = {
  neutral: "text-foreground",
  critical: "text-destructive",
  warning: "text-warning-foreground",
  blue: "text-info-foreground",
  success: "text-success-foreground",
};

const STATE_TONE: Record<HistoryStoryState, Tone> = {
  REPORTED: "warning",
  SENT_BACK: "critical",
  TAKEN: "blue",
  WAITS_APPROVAL: "warning",
  BEING_REPAIRED: "blue",
  REPAIRED: "success",
  BACK_ON_ROAD: "success",
  REFUSED: "critical",
  CANCELLED: "neutral",
  DISMISSED: "neutral",
  PLANNED: "neutral",
  UNDER_WAY: "blue",
  CLOSED: "neutral",
};

/** The same signs as the steps of a repair. */
const REPAIR_ICON: Partial<Record<HistoryStoryState, LucideIcon>> = {
  REPORTED: TriangleAlert,
  SENT_BACK: Undo2,
  TAKEN: UserRound,
  WAITS_APPROVAL: Hourglass,
  BEING_REPAIRED: Wrench,
  REPAIRED: CircleCheck,
  BACK_ON_ROAD: ShieldCheck,
  REFUSED: CircleX,
};

const KIND_ICON: Record<VehicleHistoryKind, LucideIcon> = {
  MAINTENANCE: Wrench,
  MONEY: Receipt,
  STOCK: Package,
  TRIPS: Route,
  DOCUMENTS: FileText,
  READINGS: Gauge,
  ASSIGNMENTS: UserRound,
  LIFECYCLE: Flag,
  NOTES: StickyNote,
};

function storyTone(story: VehicleStory): Tone {
  if (story.state === null) return "neutral";
  return story.state === "REPORTED" && story.offRoad ? "critical" : STATE_TONE[story.state];
}

export function StoryIcon({ story, small = false }: { story: VehicleStory; small?: boolean }) {
  const Icon =
    story.kind === "MAINTENANCE" && story.state !== null
      ? (REPAIR_ICON[story.state] ?? Wrench)
      : story.kind === "MONEY" && story.params["direction"] === "REVENUE"
        ? Banknote
        : story.root.entityType === "vehicle_warranty"
          ? ShieldCheck
          : KIND_ICON[story.kind];
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center",
        small ? "size-6 rounded-md" : "size-8 rounded-lg",
        TONE_SQUARE[storyTone(story)],
      )}
    >
      <Icon className={small ? "size-3.5" : "size-4"} />
    </span>
  );
}

/** Where the story stands now, in the words and colour its sign wears. */
export function StoryStatusBadge({ story }: { story: VehicleStory }) {
  const { t } = useTranslation();
  if (story.state === null) return null;
  return <span className={cn("font-medium", TONE_TEXT[storyTone(story)])}>{t(`history.state.${story.state}`)}</span>;
}
