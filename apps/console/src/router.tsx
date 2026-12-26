import { createRootRoute, createRoute, createRouter, Outlet, type RouterHistory } from "@tanstack/react-router";
import { SetupPage } from "./auth/SetupPage";
import { SignInPage } from "./auth/SignInPage";
import { FailedPage, NotFoundPage } from "./shell/notices";
import { Shell } from "./shell/Shell";
import { TenantScreen } from "./tenants/TenantScreen";
import { TenantsScreen } from "./tenants/TenantsScreen";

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

const companies = createRoute({ getParentRoute: () => app, path: "/", component: TenantsScreen });

const company = createRoute({ getParentRoute: () => app, path: "/companies/$slug", component: TenantScreen });

export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    routeTree: root.addChildren([signIn, setup, app.addChildren([companies, company])]),
    defaultErrorComponent: FailedPage,
    ...(history === undefined ? {} : { history }),
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
