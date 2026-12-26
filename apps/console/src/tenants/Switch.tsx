import { cn } from "@/lib/utils";

/** Shows the saved state and asks for the other one: it never moves by itself. */
export function Switch({
  on,
  held,
  labelledBy,
  describedBy,
  onAsk,
}: {
  on: boolean;
  /** Another module holds it. It stays reachable by keyboard, so the reason beside it gets read out. */
  held: boolean;
  labelledBy: string;
  describedBy: string;
  onAsk: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-disabled={held}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      onClick={() => {
        if (!held) onAsk();
      }}
      className="group -mr-1.5 inline-flex h-11 w-13 items-center justify-center outline-none aria-disabled:cursor-not-allowed"
    >
      <span className="rounded-full ring-offset-2 ring-offset-card group-focus-visible:ring-2 group-focus-visible:ring-foreground">
        <span
          className={cn(
            "flex h-6 w-10 items-center rounded-full border-2 px-0.5 transition-colors group-aria-disabled:opacity-50",
            on ? "border-primary bg-primary" : "border-muted-foreground",
          )}
        >
          <span
            className={cn(
              "size-4 rounded-full transition-transform",
              on ? "translate-x-4 bg-primary-foreground" : "bg-muted-foreground",
            )}
          />
        </span>
      </span>
    </button>
  );
}
