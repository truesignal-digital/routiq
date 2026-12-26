import { useState } from "react";
import { Outlet } from "@tanstack/react-router";
import { Menu } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { SignedIn } from "../auth/SignedIn";
import { PlatformBadge } from "./PlatformBadge";
import { Sidebar } from "./Sidebar";
import { Trail } from "./Trail";
import { TopBar } from "./TopBar";

export function Shell() {
  return (
    <SignedIn>
      <div className="min-h-dvh md:pl-60">
        <PhoneBar />
        <aside className="dark fixed inset-y-0 left-0 hidden w-60 overflow-y-auto border-r bg-background text-foreground scheme-dark md:block">
          <Sidebar />
        </aside>
        <div className="hidden min-h-12 items-center gap-3 border-b px-6 text-sm md:flex">
          <Trail />
          <PlatformBadge />
        </div>
        <main className="mx-auto w-full max-w-[1248px] px-4 py-6 sm:px-6">
          <Outlet />
        </main>
      </div>
    </SignedIn>
  );
}

function PhoneBar() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <TopBar
        className="md:hidden"
        start={
          <SheetTrigger
            render={<Button type="button" variant="ghost" size="icon" className="-ml-2.5" aria-label={t("shell.menu")} />}
          >
            <Menu aria-hidden className="size-5" />
          </SheetTrigger>
        }
      />
      <SheetContent side="left" className="dark overflow-y-auto bg-background text-foreground scheme-dark">
        <SheetTitle className="sr-only">{t("shell.navigation")}</SheetTitle>
        <Sidebar onNavigate={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  );
}
