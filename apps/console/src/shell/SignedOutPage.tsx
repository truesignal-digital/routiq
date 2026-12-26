import type { ReactNode } from "react";
import { LanguageSwitch } from "./LanguageSwitch";
import { TopBar } from "./TopBar";
import { useTabTitle } from "./tab-title";

/** The frame of every page outside the app: sign-in, setup and notices. */
export function SignedOutPage({ title, lead, children }: { title: string; lead?: ReactNode; children?: ReactNode }) {
  useTabTitle(title);
  return (
    <div className="min-h-dvh">
      <TopBar end={<LanguageSwitch />} />
      <main className="mx-auto w-full max-w-sm px-6 py-10 md:pt-24">
        <h1 className="font-heading text-2xl font-semibold">{title}</h1>
        {lead !== undefined && <div className="mt-2 text-sm text-muted-foreground">{lead}</div>}
        {children !== undefined && <div className="mt-8">{children}</div>}
      </main>
    </div>
  );
}
