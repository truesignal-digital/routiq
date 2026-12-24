import { Suspense, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CatchBoundary, type ErrorComponentProps } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { FormDialog, FormDialogHeader, FormHostStep } from "@/components/command-form.js";
import { LoadingState } from "@/components/page.js";
import { useActiveSession } from "../auth/store.js";
import { SectionError } from "../shell/RoutePending.js";
import { ActionRow, ActionRows } from "./ActionRow.js";
import type { ActionChoice } from "./choices.js";
import type { ActionChoiceKey } from "./keys.js";

/**
 * "What do you want to do?": the member says what happened in their own
 * words, and the form for it opens in the same dialog. A choice opened from
 * the list keeps a way back to it; one opened directly from a page has none.
 */
export function ActionDialog({
  choices,
  first,
  onClose,
}: {
  choices: readonly ActionChoice[];
  first: ActionChoiceKey | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [key, setKey] = useState(first);
  const [last, setLast] = useState<ActionChoiceKey>();
  const chosen = choices.find((choice) => choice.key === key);
  const form = chosen !== undefined && "form" in chosen.opens ? { ...chosen.opens, title: t(chosen.labelKey) } : undefined;

  // The row that had focus is gone once its form shows, and back again: focus follows.
  const formRef = useRef<HTMLDivElement>(null);
  const lastRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (last === undefined) return;
    (key === undefined ? lastRef : formRef).current?.focus();
  }, [key, last]);

  // Action opens over any page, and a form refreshes only its own module's
  // reads, so the first page's figures and its to-do list are read again here.
  const queryClient = useQueryClient();
  const slug = useActiveSession()?.workspaceSlug;
  const saved = () => {
    for (const read of ["dashboard", "attention"]) {
      void queryClient.invalidateQueries({ queryKey: ["ws", slug, read] });
    }
  };

  return (
    <FormDialog onClose={onClose} width={form?.width}>
      {form === undefined || key === undefined ? (
        <>
          <FormDialogHeader title={t("action.title")} />
          <ActionRows label={t("action.title")} className="min-h-0 overflow-y-auto py-1">
            {choices.map((choice) => (
              <ActionRow
                key={choice.key}
                ref={choice.key === last ? lastRef : undefined}
                icon={choice.icon}
                to={"to" in choice.opens ? choice.opens.to : undefined}
                onChoose={() => {
                  if ("to" in choice.opens) {
                    onClose();
                    return;
                  }
                  setLast(choice.key);
                  setKey(choice.key);
                }}
              >
                {t(choice.labelKey)}
              </ActionRow>
            ))}
          </ActionRows>
        </>
      ) : (
        <FormHostStep
          title={form.title}
          back={first === undefined ? { label: t("action.button"), onBack: () => setKey(undefined) } : undefined}
        >
          <div ref={formRef} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
            <CatchBoundary
              getResetKey={() => key}
              errorComponent={(props: ErrorComponentProps) => (
                <>
                  <FormDialogHeader title={form.title} />
                  <div className="p-4">
                    <SectionError {...props} />
                  </div>
                </>
              )}
            >
              <Suspense
                fallback={
                  <>
                    <FormDialogHeader title={form.title} />
                    <div className="p-4">
                      <LoadingState label={t("action.opening")} />
                    </div>
                  </>
                }
              >
                <form.form surface="panel" onDone={saved} onDismiss={onClose} />
              </Suspense>
            </CatchBoundary>
          </div>
        </FormHostStep>
      )}
    </FormDialog>
  );
}
