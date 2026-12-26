// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { Role } from "@routiq/contracts";
import { CommandForm } from "@/components/command-form.js";
import { MeCtx, type MeContext } from "../auth/me.js";
import { i18n } from "../i18n/index.js";
import { APP_MODULES } from "../modules/index.js";
import { installModules, type ActionFormProps, type WebModuleManifest } from "../modules/manifest.js";
import { commandClient } from "../commands/instance.js";
import { lazyScreen } from "../shell/lazy-screen.js";
import { describeCommandForm } from "../test/form-harness.js";
import { ActionDialog } from "./ActionDialog.js";
import { ActionList } from "./ActionList.js";
import { ActionProvider, useAction } from "./ActionProvider.js";
import { actionChoices, isActionGroup } from "./choices.js";

const ASSET_ID = "00000000-0000-4000-8000-000000000004";
const truck = {
  id: ASSET_ID,
  assetCode: "VH001",
  registrationNumber: "LT 123 AB",
  manufacturer: "Mercedes",
  model: "Actros",
  branch: { code: "DLA", name: "Douala" },
};
vi.mock("../assets/useAssets.js", async (original) => ({
  ...(await original<object>()),
  useAssets: () => ({
    data: { pages: [{ items: [truck], nextCursor: null }] },
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
}));

function ProblemForm({ onDismiss }: ActionFormProps) {
  return (
    <CommandForm
      surface="panel"
      title="Report a problem"
      command="report-issue"
      ready
      submitting={false}
      onSubmit={onDismiss}
      onDismiss={onDismiss}
    >
      <label>
        What is wrong
        <input />
      </label>
    </CommandForm>
  );
}

/** The real manifests, with the forms this test opens replaced. */
function withForms(fuel: () => Promise<{ Fuel: () => ReactElement }>): WebModuleManifest[] {
  return APP_MODULES.map((manifest) => ({
    ...manifest,
    actions: {
      ...manifest.actions,
      ...(manifest.code === "MAINTENANCE"
        ? { problem: { form: lazyScreen(() => Promise.resolve({ ProblemForm }), "ProblemForm") } }
        : {}),
      ...(manifest.code === "FINANCE" ? { fuel: { form: lazyScreen(fuel, "Fuel") } } : {}),
      ...(manifest.code === "INVENTORY"
        ? { "count-items": { form: lazyScreen(() => Promise.resolve({ ProblemForm }), "ProblemForm") } }
        : {}),
    },
  }));
}

function OpenButton() {
  const { open } = useAction();
  return (
    <button type="button" onClick={() => open()}>
      Open the list
    </button>
  );
}

async function renderAction(role: Role) {
  const me = {
    principalId: "22222222-2222-4222-8222-222222222222",
    role,
    enabledModules: ["CORE", ...APP_MODULES.map((manifest) => manifest.code)],
    enabledPresets: ["TRUCKING"],
  } as unknown as MeContext;
  const root = createRootRoute({
    component: () => (
      <MeCtx.Provider value={me}>
        <ActionProvider>
          <OpenButton />
          <Outlet />
        </ActionProvider>
      </MeCtx.Provider>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: ActionList }),
      createRoute({ getParentRoute: () => root, path: "/activities/record", component: () => <h1>Record a trip</h1> }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: "Open the list" });
  return userEvent.setup();
}

/** The form suspends while its code arrives; React wants that click awaited. */
async function choose(user: ReturnType<typeof userEvent.setup>, sentence: string) {
  const row = await screen.findByRole("button", { name: sentence });
  await act(async () => user.click(row));
}

const LIST = "What do you want to do?";
const loaded = () => Promise.resolve({ Fuel: () => <p>Fuel form</p> });

beforeAll(async () => {
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});
afterEach(() => {
  cleanup();
  installModules(APP_MODULES);
});

describe("a form Action opened", () => {
  const modules = ["CORE", ...APP_MODULES.map((manifest) => manifest.code)] as MeContext["enabledModules"];
  beforeEach(async () => {
    await import("../maintenance/ReportProblemForm.js");
    installModules(APP_MODULES);
    const problem = actionChoices("DIRECTOR", modules).find((choice) => choice.key === "problem");
    if (problem !== undefined && !isActionGroup(problem) && "form" in problem.opens) await problem.opens.form.preload();
  });

  describeCommandForm("Report a problem, inside Action", {
    command: "report-issue",
    render: ({ client, onDismiss }) => {
      // Action's forms write through the app's own client.
      vi.spyOn(commandClient, "submit").mockImplementation(client.submit);
      return <ActionDialog choices={actionChoices("DIRECTOR", modules)} first="problem" onClose={onDismiss} />;
    },
    opened: () => {
      expect(screen.getByRole("dialog", { name: "A vehicle has a problem" })).toBeTruthy();
      expect(screen.getByRole("combobox", { name: "Asset" })).toBeTruthy();
    },
    fill: async (user) => {
      await user.click(screen.getByRole("combobox", { name: "Asset" }));
      await user.click(await screen.findByRole("option", { name: /VH001/ }));
      await user.type(screen.getByLabelText("What is wrong?"), "Brakes");
      await user.click(screen.getByRole("radio", { name: "No" }));
    },
    payload: {
      issueId: expect.any(String) as string,
      assetId: ASSET_ID,
      description: "Brakes",
      safetyCritical: true,
    },
  });
});

describe("the Action dialog", () => {
  // The harness above puts the language back to French when it is done.
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens the form for what the member chose, and leads back to the list", async () => {
    installModules(withForms(loaded));
    const user = await renderAction("DRIVER");
    await user.click(screen.getByRole("button", { name: "Open the list" }));
    const dialog = await screen.findByRole("dialog", { name: LIST });
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(6);
    await choose(user, "My vehicle has a problem");

    expect(await screen.findByRole("dialog", { name: "My vehicle has a problem" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Back to Action" }));

    const again = await screen.findByRole("dialog", { name: LIST });
    const row = within(again).getByRole("button", { name: "My vehicle has a problem" });
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  it("asks which job at the store, and leads back one step at a time", async () => {
    installModules(withForms(loaded));
    const user = await renderAction("ADMIN");
    await user.click(screen.getByRole("button", { name: "Open the list" }));
    await choose(user, "I have work to do at the store");

    const store = await screen.findByRole("dialog", { name: "What do you want to do at the store?" });
    expect(within(store).getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      "Items arrived at the store",
      "I am taking items from the store",
      "We need to order items",
      "We are sending items to another store",
      "I am counting items in the store",
    ]);
    await choose(user, "I am counting items in the store");
    expect(await screen.findByRole("dialog", { name: "I am counting items in the store" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Back to Store" }));
    const counted = await screen.findByRole("button", { name: "I am counting items in the store" });
    await waitFor(() => expect(document.activeElement).toBe(counted));

    await user.click(screen.getByRole("button", { name: "Back to Action" }));
    const again = await screen.findByRole("dialog", { name: LIST });
    const row = within(again).getByRole("button", { name: "I have work to do at the store" });
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  it("closes the whole dialog when the form is done", async () => {
    installModules(withForms(loaded));
    const user = await renderAction("DRIVER");
    await user.click(screen.getByRole("button", { name: "Open the list" }));
    await choose(user, "My vehicle has a problem");
    await user.click(await screen.findByRole("button", { name: "Report the problem" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("goes to the page of a choice too long for a dialog", async () => {
    const user = await renderAction("DIRECTOR");
    await user.click(screen.getByRole("button", { name: "Open the list" }));
    await choose(user, "A vehicle is leaving or came back");
    const trips = await screen.findByRole("dialog", { name: "What happened on the road?" });
    await user.click(within(trips).getByRole("link", { name: "An activity is already over, and nobody recorded it" }));
    expect(await screen.findByRole("heading", { name: "Record a trip" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("opens a choice directly from a first page, with no list to go back to", async () => {
    installModules(withForms(loaded));
    const user = await renderAction("DRIVER");
    await choose(user, "My vehicle has a problem");
    expect(await screen.findByRole("dialog", { name: "My vehicle has a problem" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back to Action" })).toBeNull();
  });

  it("says so when a form's code does not arrive, and opens it on Retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    const fuel = vi.fn(loaded).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    installModules(withForms(fuel));
    const user = await renderAction("DRIVER");
    await user.click(screen.getByRole("button", { name: "Open the list" }));
    await choose(user, "I bought fuel");
    await choose(user, "Try again");
    expect(await screen.findByText("Fuel form")).toBeTruthy();
    vi.unstubAllGlobals();
  });
});
