import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { useMeContext } from "../auth/me.js";
import { ActionDialog } from "./ActionDialog.js";
import { actionChoices, type ActionChoice } from "./choices.js";
import type { ActionChoiceKey } from "./keys.js";

interface ActionState {
  /** What this member can choose; empty when their company has none of it on. */
  choices: readonly ActionChoice[];
  /** Opens the list, or one choice of it directly. */
  open: (key?: ActionChoiceKey) => void;
}

const ActionContext = createContext<ActionState>({ choices: [], open: () => undefined });

export function useAction(): ActionState {
  return useContext(ActionContext);
}

/**
 * Holds the Action dialog for the whole shell: the header's button, the phone
 * bar's and a first page's list all open the same one. The phone bar steps
 * aside while a dialog is open, so it cannot hold it itself.
 */
export function ActionProvider({ children }: { children: ReactNode }) {
  const me = useMeContext();
  const role = me?.role;
  const enabledModules = me?.enabledModules;
  const choices = useMemo(() => actionChoices(role, enabledModules), [role, enabledModules]);
  const [opened, setOpened] = useState<{ first: ActionChoiceKey | undefined }>();
  const value = useMemo<ActionState>(() => ({ choices, open: (key) => setOpened({ first: key }) }), [choices]);
  return (
    <ActionContext.Provider value={value}>
      {children}
      {opened !== undefined && (
        <ActionDialog choices={choices} first={opened.first} onClose={() => setOpened(undefined)} />
      )}
    </ActionContext.Provider>
  );
}
