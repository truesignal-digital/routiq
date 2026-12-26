import { useEffect, useState, type ReactNode } from "react";
import { LayoutGrid, SlidersHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { DashboardCard } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { EmptyState } from "@/components/page";
import { Button } from "@/components/ui/button";
import { CardPicker } from "./CardPicker.js";
import { CardRoom, RoomFor } from "./card-room.js";
import { BoardSkeleton, DashboardBoard } from "./DashboardBoard.js";
import { LayoutStatus } from "./LayoutStatus.js";
import { offeredCards, sameLayout, standardLayout, withCard, withoutCard, type CardViewer } from "./layout-cards.js";
import { recall, remember, usePageOwner } from "./page-memory.js";
import { useDashboardLayout } from "./useDashboardLayout.js";

/** The cards that say something without the money read. When it fails, one message stands for the others, where the first of them was. */
const WITHOUT_MONEY: ReadonlySet<DashboardCard> = new Set(["todo", "comingUp", "fleet"]);

/** The Dashboard as this person arranged it, with the button that changes which cards it has. */
export function useMyDashboard(page: {
  overview: CardViewer["overview"];
  range: string | undefined;
  /** The money read failed: said once for the page. */
  failed: ReactNode;
}) {
  const { t } = useTranslation();
  const { role, enabledModules } = useMeContext() ?? {};
  const mine = useDashboardLayout();
  const owner = usePageOwner();
  const { overview, failed, range } = page;
  const [customizing, setCustomizing] = useState(false);

  const standard = standardLayout(role);
  const layout = mine.cards ?? standard;
  const lastOffered = overview === undefined ? recall(owner).offered : undefined;
  const offered = offeredCards({ role, enabledModules, overview }).filter((card) => lastOffered?.includes(card) ?? true);
  const placed = layout.map(({ card }) => card).filter((card) => offered.includes(card));
  const firstMoneyCard = placed.find((card) => !WITHOUT_MONEY.has(card));

  useEffect(() => {
    if (overview !== undefined) remember(owner, { offered: offeredCards({ role, enabledModules, overview }) });
  }, [owner, role, enabledModules, overview]);

  const cardName = (card: DashboardCard) => t(`dashboard.cards.${card}.title`);
  const remove = (card: DashboardCard) => mine.arrange(withoutCard(layout, card), { kind: "removed", name: cardName(card) });
  const customize = (
    <Button variant="outline" disabled={!mine.editable} onClick={() => setCustomizing(true)}>
      <SlidersHorizontal aria-hidden />
      {t("dashboard.board.customize")}
    </Button>
  );

  return {
    placed,
    /** Nothing under the board may be drawn before it: the board would push it down. */
    pending: mine.pending,
    notice: <LayoutStatus layout={mine} />,
    action: (
      <div className="flex items-center gap-3">
        <span role="status" className="text-sm text-muted-foreground empty:hidden max-sm:sr-only">
          {mine.unsaved?.status === "saving" && t("commands.arrange-my-dashboard.submitting")}
        </span>
        {customize}
      </div>
    ),
    board: (renderCard: (card: DashboardCard) => ReactNode) => (
      <>
        {mine.pending ? (
          <BoardSkeleton />
        ) : placed.length === 0 ? (
          <EmptyState icon={<LayoutGrid aria-hidden />} message={t("dashboard.board.empty")} />
        ) : (
          <DashboardBoard
            layout={layout}
            shown={failed ? placed.filter((card) => WITHOUT_MONEY.has(card) || card === firstMoneyCard) : placed}
            editable={mine.editable}
            cardName={cardName}
            renderCard={(card) => (
              <CardRoom card={card} range={range}>
                {failed && card === firstMoneyCard ? <RoomFor>{failed}</RoomFor> : renderCard(card)}
              </CardRoom>
            )}
            onMove={(card, next) => mine.arrange(next, { kind: "moved", name: cardName(card) })}
            onRemove={remove}
          />
        )}
        {customizing && (
          <CardPicker
            offered={offered}
            shown={placed}
            cardName={cardName}
            onAdd={(card) => mine.arrange(withCard(layout, card, offered), { kind: "added", name: cardName(card) })}
            onRemove={remove}
            onStandard={sameLayout(layout, standard) ? undefined : () => mine.arrange(null, { kind: "standard" })}
            onClose={() => setCustomizing(false)}
          />
        )}
      </>
    ),
  };
}
