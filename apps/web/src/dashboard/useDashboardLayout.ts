import { useEffect, useMemo, useSyncExternalStore } from "react";
import { queryOptions, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { DashboardLayoutResponse } from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { commandClient } from "../commands/instance.js";
import { authed } from "../lib/list-query.js";
import { closeToast, notifyCommandError, notifyCommandSuccess } from "../lib/notify.js";
import { i18n } from "../i18n/index.js";
import { isPlaced, type DashboardLayout } from "./layout-cards.js";
import { LayoutSaver, type LayoutChange, type UnsavedLayout } from "./layout-saver.js";
import { recall, remember, usePageOwner } from "./page-memory.js";

/** Structural. A card this web build does not know, stored by a newer one, is skipped rather than failing the page. */
export function readDashboardLayout(value: unknown): DashboardLayoutResponse | undefined {
  if (typeof value !== "object" || value === null || !("cards" in value) || !("version" in value)) return undefined;
  const { cards, version } = value;
  if (typeof version !== "number") return undefined;
  if (cards === null) return { cards, version };
  return Array.isArray(cards) ? { cards: cards.filter(isPlaced), version } : undefined;
}

export async function fetchDashboardLayout(
  token: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<DashboardLayoutResponse> {
  const response = await fetchImpl("/v1/dashboards/layout", {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`DASHBOARD_LAYOUT_${response.status}`);
  const layout = readDashboardLayout(await response.json());
  if (layout === undefined) throw new Error("DASHBOARD_LAYOUT_SHAPE");
  return layout;
}

/** Kept per person: two people sign in on the same phone. */
export function dashboardLayoutQueryOptions(workspaceSlug: string | undefined, username: string | undefined) {
  return queryOptions({
    queryKey: ["ws", workspaceSlug, "dashboards", "layout", username],
    enabled: workspaceSlug !== undefined && username !== undefined,
    queryFn: authed((token, signal) => fetchDashboardLayout(token, signal)),
  });
}

const savers = new WeakMap<QueryClient, Map<string, LayoutSaver>>();
let lastSavedToast: string | undefined;

function sayUndoable(change: LayoutChange, undo: () => void) {
  // Two offers to undo would leave the reader guessing what the older one brings back.
  if (lastSavedToast !== undefined) closeToast(lastSavedToast);
  const values = "name" in change ? { name: change.name } : undefined;
  lastSavedToast = notifyCommandSuccess("finance", `dashboardCards.${change.kind}`, [], {
    ...(values === undefined ? {} : { values }),
    ...(change.kind === "undone" ? {} : { action: { label: i18n.t("dashboard.board.undo"), onClick: undo } }),
  });
}

function saverOf(queryClient: QueryClient, slug: string | undefined, username: string | undefined): LayoutSaver {
  const mine = savers.get(queryClient) ?? new Map<string, LayoutSaver>();
  savers.set(queryClient, mine);
  const key = `${slug}:${username}`;
  const known = mine.get(key);
  if (known !== undefined) return known;
  const saver = new LayoutSaver({
    client: commandClient,
    reread: () => queryClient.fetchQuery({ ...dashboardLayoutQueryOptions(slug, username), staleTime: 0 }),
    onSaved: sayUndoable,
    onFailed: (code) => notifyCommandError("finance", code),
  });
  mine.set(key, saver);
  return saver;
}

export interface MyDashboardLayout {
  /** Null is the standard Dashboard. */
  cards: DashboardLayout | null;
  /** False until the stored layout is read, and when it can't be: changing one never seen would write over it. */
  editable: boolean;
  /** True until there is an arrangement to draw: the account's, or the last one seen on this device. */
  pending: boolean;
  /** The read failed: the last one seen on this device stands in for it, or the standard Dashboard. */
  failed: false | "lastKnown" | "standard";
  reload: () => void;
  unsaved: UnsavedLayout | undefined;
  arrange: (cards: DashboardLayout | null, change: LayoutChange) => void;
  retry: () => void;
  keepMine: () => void;
  takeOther: () => void;
}

/** The reader's own arrangement of the Dashboard (#883), kept on their account and saved as they change it. */
export function useDashboardLayout(): MyDashboardLayout {
  const session = useActiveSession();
  const queryClient = useQueryClient();
  const { workspaceSlug, username } = session ?? {};
  const saver = useMemo(() => saverOf(queryClient, workspaceSlug, username), [queryClient, workspaceSlug, username]);
  const query = useQuery(dashboardLayoutQueryOptions(workspaceSlug, username));
  const held = useSyncExternalStore(saver.subscribe, saver.current);
  const data = query.data;
  const owner = usePageOwner();
  const lastKnown = data === undefined ? recall(owner).cards : undefined;
  const unsaved = held?.status === "saved" && (data?.version ?? 0) >= (held.version ?? 0) ? undefined : held;

  useEffect(() => {
    if (data !== undefined) remember(owner, { cards: data.cards });
  }, [owner, data]);

  useEffect(() => {
    const retry = () => saver.retry();
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [saver]);

  return {
    cards: unsaved === undefined ? (data?.cards ?? lastKnown ?? null) : unsaved.cards,
    editable: data !== undefined,
    pending: query.isPending && lastKnown === undefined,
    failed: query.isError && data === undefined && (lastKnown === undefined ? "standard" : "lastKnown"),
    reload: () => void query.refetch(),
    unsaved,
    arrange: (cards, change) => {
      if (data !== undefined) saver.arrange(cards, change, data);
    },
    retry: () => saver.retry(),
    keepMine: () => saver.keepMine(),
    takeOther: () => saver.takeOther(),
  };
}
