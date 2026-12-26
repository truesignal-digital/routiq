import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { readChanges, readWorkspace, readWorkspaces, type Cursor } from "./api";

const paged = {
  initialPageParam: undefined as Cursor,
  getNextPageParam: (page: { nextCursor: string | null }): Cursor => page.nextCursor ?? undefined,
};

export const workspacesQuery = infiniteQueryOptions({
  queryKey: ["workspaces"],
  queryFn: ({ pageParam }) => readWorkspaces(pageParam),
  ...paged,
});

/** Everything read about one company: refetching this key reads its setup and its changes again. */
export const workspaceKey = (slug: string) => ["workspace", slug] as const;

export const workspaceQuery = (slug: string) =>
  queryOptions({ queryKey: [...workspaceKey(slug), "setup"], queryFn: () => readWorkspace(slug) });

export const changesQuery = (slug: string) =>
  infiniteQueryOptions({
    queryKey: [...workspaceKey(slug), "changes"],
    queryFn: ({ pageParam }) => readChanges(slug, pageParam),
    ...paged,
  });
