import { createRootRoute, createRoute, createRouter, Outlet, type RouterHistory } from "@tanstack/react-router";
import { SetupPage } from "./auth/SetupPage";
import { SignInPage } from "./auth/SignInPage";
import { HomePage } from "./shell/HomePage";
import { FailedPage, NotFoundPage } from "./shell/notices";
import { Shell } from "./shell/Shell";

const root = createRootRoute({ component: Outlet, notFoundComponent: NotFoundPage });

const signIn = createRoute({
  getParentRoute: () => root,
  path: "/sign-in",
  validateSearch: (search): { reason?: "ended" } => (search.reason === "ended" ? { reason: "ended" } : {}),
  component: SignInPage,
});

const setup = createRoute({ getParentRoute: () => root, path: "/setup", component: SetupPage });

/** Every page of the app goes under this route: `Shell` renders none of them without a session. */
const app = createRoute({ getParentRoute: () => root, id: "app", component: Shell });

const home = createRoute({ getParentRoute: () => app, path: "/", component: HomePage });

export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    routeTree: root.addChildren([signIn, setup, app.addChildren([home])]),
    defaultErrorComponent: FailedPage,
    ...(history === undefined ? {} : { history }),
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
