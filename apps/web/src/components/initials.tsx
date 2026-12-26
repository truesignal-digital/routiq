import { cn } from "@/lib/utils"

/** The first and last initial of a person's name, beside the name itself: never the only thing that says who. */
function Initials({ name, className }: { name: string; className?: string }) {
  const words = name.split(/\s+/).filter((word) => /^\p{L}/u.test(word))
  const letters = [words[0], words.length > 1 ? words.at(-1) : undefined].map((word) => word?.charAt(0) ?? "").join("")
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-6 shrink-0 place-items-center rounded-full bg-muted text-[0.625rem] font-semibold text-muted-foreground",
        className,
      )}
    >
      {letters === "" ? "?" : letters.toLocaleUpperCase()}
    </span>
  )
}

export { Initials }
