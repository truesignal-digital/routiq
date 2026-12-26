import {
  IMPORT_ROW_STATES,
  type ImportKindsResponse,
  type ImportResponse,
  type ImportRowState,
  type ImportRowsResponse,
  type ImportsResponse,
} from "@routiq/contracts";
import { queryOptions, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useActiveSession } from "../auth/store.js";
import { authed, listQueryOptions } from "../lib/list-query.js";

export type ImportSheet = ImportResponse["sheets"][number];
export type ImportColumn = ImportSheet["columns"][number];
export type ImportField = ImportResponse["fields"][number];
export type ImportQuestion = ImportResponse["questions"][number];
export type ImportProblem = ImportResponse["problems"][number];
export type ImportTotal = ImportResponse["totals"][number];

/** While the server saves the rows, its progress is read again this often. */
const WHILE_RUNNING_MS = 2_000;

type Guard<T> = (body: unknown) => body is T;

function has(body: unknown, lists: readonly string[]): boolean {
  if (typeof body !== "object" || body === null) return false;
  return lists.every((key) => Array.isArray((body as Record<string, unknown>)[key]));
}

const isKinds: Guard<ImportKindsResponse> = (body): body is ImportKindsResponse => has(body, ["kinds"]);
const isImports: Guard<ImportsResponse> = (body): body is ImportsResponse => has(body, ["imports"]);
const isRows: Guard<ImportRowsResponse> = (body): body is ImportRowsResponse => has(body, ["rows"]);
const isImport: Guard<ImportResponse> = (body): body is ImportResponse =>
  has(body, ["sheets", "fields", "questions", "totals", "problems", "groups", "behind", "compared"]) &&
  typeof (body as { rowVersion?: unknown }).rowVersion === "number" &&
  typeof (body as { mayConfirm?: unknown }).mayConfirm === "boolean" &&
  typeof (body as { counts?: unknown }).counts === "object";

async function read<T>(path: string, token: string, guard: Guard<T>, signal: AbortSignal | undefined, fetchImpl: typeof fetch): Promise<T> {
  const response = await fetchImpl(path, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(`IMPORTS_${response.status}`);
  if (!guard(body)) throw new Error("IMPORTS_SHAPE");
  return body;
}

export function fetchImportFile(token: string, importId: string, fetchImpl: typeof fetch = fetch): Promise<{ url: string }> {
  const guard: Guard<{ url: string }> = (body): body is { url: string } =>
    typeof (body as { url?: unknown } | undefined)?.url === "string";
  return read(`/v1/imports/${importId}/file`, token, guard, undefined, fetchImpl);
}

/** Every import read of one company sits under this key, so a write refreshes them together. */
export function importsKey(workspaceSlug: string | undefined) {
  return ["ws", workspaceSlug, "imports"] as const;
}

export function importKindsQueryOptions(workspaceSlug: string | undefined) {
  return queryOptions({
    queryKey: [...importsKey(workspaceSlug), "kinds"],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) => read("/v1/import-kinds", token, isKinds, signal, fetch)),
  });
}

export function importsQueryOptions(workspaceSlug: string | undefined) {
  return queryOptions({
    queryKey: [...importsKey(workspaceSlug), "list"],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) => read("/v1/imports", token, isImports, signal, fetch)),
  });
}

export function importQueryOptions(workspaceSlug: string | undefined, importId: string) {
  return queryOptions({
    queryKey: [...importsKey(workspaceSlug), "one", importId],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) => read(`/v1/imports/${importId}`, token, isImport, signal, fetch)),
    // An import that was put away answers 404; asking again changes nothing.
    retry: (failures: number, error: Error) => error.message !== "IMPORTS_404" && failures < 2,
  });
}

export function importRowsQueryOptions(workspaceSlug: string | undefined, importId: string, state: ImportRowState | undefined) {
  return listQueryOptions(
    [...importsKey(workspaceSlug), "rows", importId, state ?? "ALL"],
    workspaceSlug,
    { ...(state !== undefined && { state }) },
    (token, params, signal): Promise<ImportRowsResponse> =>
      read(`/v1/imports/${importId}/rows?${new URLSearchParams(params).toString()}`, token, isRows, signal, fetch),
  );
}

export function useImportKinds() {
  return useQuery(importKindsQueryOptions(useActiveSession()?.workspaceSlug));
}

export function useImports() {
  return useQuery(importsQueryOptions(useActiveSession()?.workspaceSlug));
}

export function useImport(importId: string) {
  const slug = useActiveSession()?.workspaceSlug;
  const queryClient = useQueryClient();
  const query = useQuery({
    ...importQueryOptions(slug, importId),
    refetchInterval: (current) => (current.state.data?.run?.state === "RUNNING" ? WHILE_RUNNING_MS : false),
  });
  const run = query.data?.run;
  const saved = run === undefined || run.state === "RUNNING" ? undefined : run.done;

  // The server saved these records, not a form on this device: every list read before them is out of date.
  useEffect(() => {
    if (saved === undefined) return;
    void queryClient.invalidateQueries({
      queryKey: ["ws", slug],
      predicate: ({ queryKey }) => queryKey[2] !== "imports",
      refetchType: "none",
    });
  }, [queryClient, slug, importId, saved]);
  return query;
}

export function useImportRows(importId: string, state: ImportRowState | undefined) {
  return useInfiniteQuery(importRowsQueryOptions(useActiveSession()?.workspaceSlug, importId, state));
}

export function isRowState(value: string): value is ImportRowState {
  return IMPORT_ROW_STATES.some((state) => state === value);
}
