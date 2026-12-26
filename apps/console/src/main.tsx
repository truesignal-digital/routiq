import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { initTheme } from "@/lib/theme";
import { App } from "./App";
import { createQueryClient } from "./auth/session";
import { createAppRouter } from "./router";
import "./i18n";
import "./styles.css";

// Before the first render, or the app paints light and then flips.
initTheme();

const root = document.getElementById("root");
if (!root) throw new Error("missing #root element");

createRoot(root).render(
  <StrictMode>
    <App client={createQueryClient()} router={createAppRouter()} />
  </StrictMode>,
);
