import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import type { ConsoleSession } from "@routiq/contracts/console";
import { useQuery } from "@tanstack/react-query";
import { LoadingPage, UnreachablePage } from "../shell/notices";
import { sessionQuery, useLeave } from "./session";

const SessionContext = createContext<ConsoleSession | undefined>(undefined);

/** Renders its children only while the server confirms a full session. */
export function SignedIn({ children }: { children: ReactNode }) {
  const session = useQuery(sessionQuery);
  const leave = useLeave();
  const wasSignedIn = useRef(false);

  useEffect(() => {
    if (session.data) wasSignedIn.current = true;
    if (session.data === null) leave(wasSignedIn.current ? "ended" : undefined);
  }, [session.data, leave]);

  if (session.data) return <SessionContext value={session.data}>{children}</SessionContext>;
  if (session.isError) {
    return <UnreachablePage onRetry={() => void session.refetch()} retrying={session.isFetching} />;
  }
  return <LoadingPage />;
}

export function useSession(): ConsoleSession {
  const session = useContext(SessionContext);
  if (session === undefined) throw new Error("useSession is used outside <SignedIn>");
  return session;
}
