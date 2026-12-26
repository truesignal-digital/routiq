import { cn } from "@/lib/utils";

/** Shows the saved state and asks for the other one: it never moves by itself. */
export function Switch({
  on,
  disabled,
  labelledBy,
  describedBy,
  onAsk,
}: {
  on: boolean;
  disabled: boolean;
  labelledBy: string;
  describedBy: string;
  onAsk: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onAsk}
      className="inline-flex h-11 w-13 items-center justify-center rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span
        className={cn(
          "flex h-6 w-10 items-center rounded-full border-2 px-0.5 transition-colors",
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
    </button>
  );
}
