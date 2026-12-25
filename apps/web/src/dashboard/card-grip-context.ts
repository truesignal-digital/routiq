import { createContext, type ReactNode } from "react";

/** The handle a card carries in its header where it can be moved: on the Dashboard, and nowhere else. */
export const CardGrip = createContext<ReactNode>(null);
