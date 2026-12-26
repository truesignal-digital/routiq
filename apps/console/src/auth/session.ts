import { useCallback } from "react";
import { QueryCache, QueryClient, queryOptions, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ConsoleError } from "../lib/request";
import { readSession } from "./api";

export const sessionQuery = queryOptions({
  queryKey: ["session"],
  queryFn: readSession,
  staleTime: 10_000,
  refetchOnWindowFocus: "always",
  // Asks again when the session is due to end; never faster than twice a
  // minute, for a computer whose clock runs ahead of the server's.
  refetchInterval: ({ state }) =>
    state.data ? Math.max(Date.parse(state.data.expiresAt) - Date.now() + 1_000, 30_000) : false,
});

export function createQueryClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    // "always": offline, a read fails and says so instead of waiting in silence.
    defaultOptions: { queries: { retry: false, networkMode: "always" } },
    queryCache: new QueryCache({
      onError: (error) => {
        if (error instanceof ConsoleError && error.code === "SESSION_REQUIRED") {
          void client.invalidateQueries({ queryKey: sessionQuery.queryKey });
        }
      },
    }),
  });
  return client;
}

/** The server just set the cookie: nothing read before it may show, and the app asks who is signed in. */
export function useEnter(): () => void {
  const client = useQueryClient();
  const navigate = useNavigate();
  return useCallback(() => {
    client.clear();
    void navigate({ to: "/", replace: true });
  }, [client, navigate]);
}

/** Back to sign-in with nothing left to read. */
export function useLeave(): (reason?: "ended") => void {
  const client = useQueryClient();
  const navigate = useNavigate();
  return useCallback(
    (reason) => {
      client.clear();
      void navigate({ to: "/sign-in", search: reason === undefined ? {} : { reason }, replace: true });
    },
    [client, navigate],
  );
}
