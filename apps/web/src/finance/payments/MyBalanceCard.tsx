import { Link } from "@tanstack/react-router";
import type { OwedItem, OwedResponse } from "@routiq/contracts";
import { ChevronRight } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatMoney } from "@/lib/format.js";
import { cn } from "@/lib/utils.js";
import { ALL_BRANCHES } from "@/shell/branch-context.js";
import { readsOwnBalance } from "./permissions.js";
import { useOwed } from "./useOwed.js";

type Total = OwedResponse["totals"][number];

/**
 * What the cash desk owes the reader and what they must give back, each with
 * its repairs. Two lines, never one difference (ADR-0019). It takes no room
 * while nothing is owed, unread or refused.
 */
export function MyBalanceCard() {
  const me = useMeContext();
  return readsOwnBalance(me?.role, me?.enabledModules) ? <MyBalance /> : null;
}

function MyBalance() {
  const { t } = useTranslation();
  const query = useOwed({ branchId: ALL_BRANCHES });
  // Every page carries the totals of the whole list.
  const totals = (query.data?.pages.at(-1)?.totals ?? []).filter(({ kind }) => kind !== "PAY");
  if (totals.length === 0) return null;
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Card data-slot="my-balance" className="gap-0 divide-y py-0">
      {totals.map((total) => {
        const own = items.filter((item) => item.owed.kind === total.kind && item.currency === total.currency);
        return (
          <BalanceLine key={`${total.kind}:${total.currency}`} total={total} items={own}>
            {query.hasNextPage && own.length < total.count && (
              <Button variant="outline" className="m-3" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
                {t("finance.entries.loadMore")}
              </Button>
            )}
          </BalanceLine>
        );
      })}
    </Card>
  );
}

function BalanceLine({ total, items, children }: { total: Total; items: readonly OwedItem[]; children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const money = (minor: number) => formatMoney(minor, { currency: total.currency, locale: i18n.language });
  return (
    <div data-kind={total.kind}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left hover:bg-muted/40"
      >
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{t(`finance.owed.toYou.${total.kind}`, { amount: money(total.amountMinor) })}</span>
          <span className="block text-sm text-muted-foreground">{t("finance.owed.counted", { count: total.count })}</span>
        </span>
        <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} aria-hidden />
      </button>
      <div id={listId} hidden={!open} className="border-t">
        <ul className="divide-y">
          {items.map((item) => (
            <li key={item.settlementId}>
              <Repair item={item} amount={money(item.owed.amountMinor)} />
            </li>
          ))}
        </ul>
        {children}
      </div>
    </div>
  );
}

function Repair({ item: { asset, workOrder }, amount }: { item: OwedItem; amount: string }) {
  const row = "flex min-h-11 items-center gap-3 px-4 py-2 text-sm";
  const words = (
    <>
      <span className="min-w-0 flex-1">{[asset?.assetCode, workOrder?.description].filter(Boolean).join(" · ")}</span>
      <span className="shrink-0 tabular-nums">{amount}</span>
    </>
  );
  if (asset === null || workOrder === null) return <p className={row}>{words}</p>;
  return (
    <Link
      to="/assets/$assetId/maintenance"
      params={{ assetId: asset.id }}
      search={{ panel: `work_order:${workOrder.id}` }}
      className={cn(row, "hover:bg-muted/40")}
    >
      {words}
    </Link>
  );
}
