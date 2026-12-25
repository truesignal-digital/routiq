import { Suspense, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CatchBoundary, type ErrorComponentProps } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { FormDialog, FormDialogHeader, FormHostStep } from "@/components/command-form.js";
import { LoadingState } from "@/components/page.js";
import { useActiveSession } from "../auth/store.js";
import { SectionError } from "../shell/RoutePending.js";
import { ActionRow, ActionRows } from "./ActionRow.js";
import { choicePage, isActionGroup, type ActionEntry } from "./choices.js";
import type { ActionKey } from "./keys.js";

/**
 * "What do you want to do?": the member says what happened in their own
 * words, and the form for it opens in the same dialog. A group opens its own
 * list first. Each step keeps a way back to the one before it; what was opened
 * directly from a page has none.
 */
export function ActionDialog({
  choices,
  first,
  onClose,
}: {
  choices: readonly ActionEntry[];
  first: ActionKey | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [key, setKey] = useState(first);
  const [left, setLeft] = useState<ActionKey>();
  // The group on screen, or the one the open form was chosen from.
  const group = choices.filter(isActionGroup).find((entry) => entry.key === key || entry.choices.some((held) => held.key === key));
  const chosen = [...choices, ...(group?.choices ?? [])].find((entry) => entry.key === key);
  const form =
    chosen !== undefined && !isActionGroup(chosen) && "form" in chosen.opens
      ? { ...chosen.opens, title: t(chosen.labelKey) }
      : undefined;
  const list =
    group !== undefined && key === group.key
      ? { title: t(`action.${group.key}.title`), entries: group.choices }
      : { title: t("action.title"), entries: choices };

  const go = (to: ActionKey | undefined) => {
    setLeft(key);
    setKey(to);
  };
  const before = group === undefined || key === group.key ? undefined : group.key;
  const back =
    key === undefined || key === first
      ? undefined
      : { label: t(before === undefined ? "action.button" : `action.${before}.back`), onBack: () => go(before) };

  // The row that had focus is gone once its step shows, and back again: focus follows.
  const stepRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLButtonElement>(null);
  const shown = useRef(key);
  useEffect(() => {
    if (shown.current === key) return;
    shown.current = key;
    (leftRef.current ?? stepRef.current)?.focus();
  }, [key]);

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
      <FormHostStep title={form?.title} back={back}>
        <div ref={stepRef} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
          {form === undefined ? (
            <>
              <FormDialogHeader title={list.title} />
              <ActionRows key={key ?? "list"} label={list.title} className="min-h-0 overflow-y-auto py-1">
                {list.entries.map((entry) => (
                  <ActionRow
                    key={entry.key}
                    ref={entry.key === left ? leftRef : undefined}
                    icon={entry.icon}
                    to={choicePage(entry)}
                    onChoose={() => (choicePage(entry) === undefined ? go(entry.key) : onClose())}
                  >
                    {t(entry.labelKey)}
                  </ActionRow>
                ))}
              </ActionRows>
            </>
          ) : (
            <CatchBoundary
              getResetKey={() => key ?? ""}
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
          )}
        </div>
      </FormHostStep>
    </FormDialog>
  );
}
