import { useRef, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useSelectedTabInView } from "@/lib/useSelectedTabInView.js";

/** One tab of a module page: its own address, so a link or Back lands on it. */
export interface ModulePageTab<K extends string = string> {
  key: K;
  label: string;
  to: string;
  /** Search the tab keeps, such as the range the page's tabs share. */
  search?: Record<string, string | undefined> | undefined;
  /**
   * Only where someone waits (To approve, Problems). Zero shows nothing: a
   * count on every tab would stop meaning "this needs you".
   */
  count?: number | undefined;
  /** The count in words for a screen reader ("6 waiting"). */
  countLabel?: string | undefined;
}

/**
 * The Module page archetype (docs/design/consistency/dashboards.html#rule): the
 * title stays the same on every tab; the one main button is the open tab's, and
 * the area under the tabs changes. Overview comes first. The caller passes only
 * the tabs this viewer may use: a tab a role can't use is hidden, never greyed.
 * With one tab left there is no bar at all.
 */
export function ModulePage<K extends string>({
  title,
  action,
  tabs,
  active,
  tabsLabel,
  children,
}: {
  title: ReactNode;
  /** The open tab's one primary action. */
  action?: ReactNode;
  tabs: readonly ModulePageTab<K>[];
  active: K;
  /** Names the tab bar for a screen reader. */
  tabsLabel: string;
  children: ReactNode;
}) {
  const bar = useRef<HTMLElement>(null);
  useSelectedTabInView(bar, `${active}:${tabs.length}`);

  return (
    <PageContainer>
      <PageHeader title={title} actions={action} />
      {tabs.length > 1 && (
        <nav
          ref={bar}
          aria-label={tabsLabel}
          data-slot="module-page-tabs"
          // Scrolls sideways on a phone rather than wrapping (dashboards.html, phone rules).
          className="-mx-4 mt-4 overflow-x-auto px-4 shadow-[inset_0_-1px_0_var(--color-border)] [scrollbar-width:none] sm:mx-0 sm:px-0"
        >
          {/* As wide as its tabs, so the bar's end padding follows the last one. */}
          <Tabs value={active} className="w-max">
            <TabsList variant="line" className="w-max gap-6 p-0">
              {tabs.map((tab) => (
                <TabsTrigger
                  key={tab.key}
                  value={tab.key}
                  className="h-full flex-none gap-1.5 px-0.5 text-sm group-data-horizontal/tabs:after:bottom-0"
                  nativeButton={false}
                  render={<Link to={tab.to} {...(tab.search === undefined ? {} : { search: tab.search })} />}
                >
                  {tab.label}
                  {tab.count !== undefined && tab.count > 0 && (
                    <span
                      data-slot="module-page-tab-count"
                      className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] bg-foreground px-1 text-[11px] font-semibold text-background tabular-nums"
                    >
                      {tab.count}
                      {tab.countLabel !== undefined && <span className="sr-only"> {tab.countLabel}</span>}
                    </span>
                  )}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </nav>
      )}
      <div className="mt-5">{children}</div>
    </PageContainer>
  );
}
