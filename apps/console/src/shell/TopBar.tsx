import type { ReactNode } from "react";
import { RoutiqLogo } from "@/components/brand/routiq-logo";
import { cn } from "@/lib/utils";
import { PlatformBadge } from "./PlatformBadge";

/** `dark` keeps the Console's frame near-black in the light theme too. */
export function TopBar({ start, end, className }: { start?: ReactNode; end?: ReactNode; className?: string }) {
  return (
    <header
      className={cn(
        "dark flex min-h-14 items-center gap-2 sm:gap-3 border-b bg-background px-4 text-foreground scheme-dark",
        className,
      )}
    >
      {start}
      <RoutiqLogo markClassName="size-7" wordmarkClassName="text-base" />
      <PlatformBadge />
      <div className="ml-auto">{end}</div>
    </header>
  );
}
