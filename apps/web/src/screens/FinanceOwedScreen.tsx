import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMeContext } from "@/auth/me.js";
import { OwedList } from "@/finance/payments/OwedList.js";
import { canReadOwedList } from "@/finance/payments/permissions.js";

/** Money › To settle (#891). Anyone who may not read it lands on Entries. */
export function FinanceOwedScreen() {
  const navigate = useNavigate();
  const me = useMeContext();
  const mayRead = canReadOwedList(me?.role, me?.enabledModules);
  useEffect(() => {
    if (me !== undefined && !mayRead) void navigate({ to: "/finance/entries", replace: true });
  }, [me, mayRead, navigate]);
  return mayRead ? <OwedList /> : null;
}
