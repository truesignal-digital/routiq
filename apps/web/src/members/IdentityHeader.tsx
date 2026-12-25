import type { ReactNode } from "react";
import { MemberBadge } from "@/shell/NameMenu.js";
import { initialOf } from "@/shell/who.js";

/** Who this is about: the round badge, the name, and one line under it. */
export function IdentityHeader({ name, line }: { name: string; line: ReactNode }) {
  return (
    <div data-slot="identity-header" className="flex min-w-0 items-center gap-3">
      <MemberBadge who={{ initial: initialOf(name) }} className="size-11 text-lg" />
      <div className="min-w-0">
        <p className="truncate text-base font-semibold">{name}</p>
        <p className="text-sm text-muted-foreground">{line}</p>
      </div>
    </div>
  );
}
