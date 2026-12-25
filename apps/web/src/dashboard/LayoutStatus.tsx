import { TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LATE_NOTICE } from "./late-notices.js";
import type { MyDashboardLayout } from "./useDashboardLayout.js";

/** What keeps the arrangement on screen from being the one on the account, and what to do about it. */
export function LayoutStatus({ layout }: { layout: MyDashboardLayout }) {
  const { t } = useTranslation();
  if (layout.failed !== false) {
    return (
      <Notice
        title={t("dashboard.board.loadFailed.title")}
        body={t(layout.failed === "lastKnown" ? "dashboard.board.loadFailed.lastKnown" : "dashboard.board.loadFailed.body")}
      >
        <Button variant="outline" onClick={layout.reload}>
          {t("home.retry")}
        </Button>
      </Notice>
    );
  }
  switch (layout.unsaved?.status) {
    case "failed":
      return (
        <Notice title={t("dashboard.board.notSaved.title")} body={t("dashboard.board.notSaved.body")}>
          <Button variant="outline" onClick={layout.retry}>
            {t("home.retry")}
          </Button>
        </Notice>
      );
    case "conflict":
      return (
        <Notice title={t("dashboard.board.conflict.title")} body={t("dashboard.board.conflict.body")}>
          <Button variant="outline" onClick={layout.keepMine}>
            {t("dashboard.board.conflict.keepMine")}
          </Button>
          <Button variant="outline" onClick={layout.takeOther}>
            {t("dashboard.board.conflict.takeOther")}
          </Button>
        </Notice>
      );
    default:
      return null;
  }
}

function Notice({ title, body, children }: { title: string; body: string; children: React.ReactNode }) {
  return (
    <Alert data-slot="layout-status" className={LATE_NOTICE}>
      <TriangleAlert aria-hidden />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{body}</AlertDescription>
      <div className="col-start-2 mt-2 flex flex-wrap gap-2">{children}</div>
    </Alert>
  );
}
