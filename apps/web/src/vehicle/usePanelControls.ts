import { useEffect, useRef, useState } from "react";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import type { PanelControls, PanelForm } from "./context.js";
import { panelParam, parsePanel, samePanel, type PanelRef, type Step } from "./model.js";
import { oneTapAction } from "./steps.js";
import { useTakeIssue } from "./useTakeIssue.js";

/**
 * The panel's page stack. The record on top is `?panel=`, so a link to it is
 * shareable and survives a reload; following a reference pushes history, so the
 * browser's Back is the panel's Back. A form lives in state only — never in the
 * URL, where a reload could resubmit it — and goes away when its record does.
 */
export function usePanelControls(assetId: string): PanelControls {
  const navigate = useNavigate();
  const router = useRouter();
  const search = useSearch({ strict: false });
  const current = parsePanel(search.panel);
  const [form, setForm] = useState<PanelForm>();
  const [trail, setTrail] = useState<PanelRef[]>([]);
  const shown = useRef(search.panel);

  useEffect(() => {
    const before = parsePanel(shown.current);
    shown.current = search.panel;
    const now = parsePanel(search.panel);
    if (samePanel(before, now)) return;
    setForm((open) =>
      open !== undefined && open.record !== undefined && !samePanel(open.record, now) ? undefined : open,
    );
    if (now === undefined) {
      setTrail([]);
      return;
    }
    // Back (ours or the browser's) lands on the record we came from.
    setTrail((stack) =>
      stack.length > 0 && samePanel(stack[stack.length - 1], now) ? stack.slice(0, -1) : stack,
    );
  }, [search.panel]);

  const setPanel = (ref: PanelRef | undefined, replace = false) =>
    void navigate({
      to: ".",
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        panel: ref === undefined ? undefined : panelParam(ref),
      }),
      replace,
    });

  const openRecord = (ref: PanelRef) => {
    if (samePanel(current, ref)) {
      setForm(undefined);
      return;
    }
    if (current !== undefined) setTrail((stack) => [...stack, current]);
    setForm((open) => (open?.record === undefined ? undefined : open));
    setPanel(ref);
  };

  const { take } = useTakeIssue();
  const openStep = (step: Step) => {
    // Reviewing is looking at the entry: its footer holds approve and reject.
    if (step.key === "review-entry" && step.record !== undefined) {
      openRecord(step.record);
      return;
    }
    const tap = oneTapAction(step.key);
    if (tap !== undefined && step.record?.kind === "issue") {
      // Taking over is a change of hands: it is done on the problem itself, whose version it needs.
      if (tap === "TAKE_OVER") openRecord(step.record);
      else void take({ id: step.record.id, rowVersion: 0, assetId }, tap);
      return;
    }
    if (step.record === undefined) {
      // A record-less form is the panel's only page.
      if (current !== undefined) setPanel(undefined, true);
      setTrail([]);
      setForm({ key: step.key, record: undefined });
      return;
    }
    setForm({ key: step.key, record: step.record });
    if (!samePanel(current, step.record)) {
      if (current !== undefined) setTrail((stack) => [...stack, current]);
      setPanel(step.record);
    }
  };

  return {
    current,
    previous: trail[trail.length - 1],
    form,
    openRecord,
    openStep,
    closeForm: () => setForm(undefined),
    back: () => {
      // The panel's own way back, not the phone's: a form beside it stays open.
      if (trail.length > 0) router.history.back({ ignoreBlocker: true });
    },
    close: () => {
      setForm(undefined);
      setTrail([]);
      if (current !== undefined) setPanel(undefined, true);
    },
  };
}
