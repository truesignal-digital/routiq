// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  search: { redirect: undefined as string | undefined, company: undefined as string | undefined },
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  // Every address is a page here; auth/after-sign-in.test.ts asks the real route tree.
  useRouter: () => ({ getMatchedRoutes: () => ({ foundRoute: {}, matchedRoutes: [{ id: "/app" }] }) }),
  useSearch: () => mocks.search,
}));

vi.mock("../auth/api.js", () => ({ login: mocks.login, logout: mocks.logout }));

const { LoginScreen } = await import("./LoginScreen.js");
const { clearSessionEndedNotice, endSessionIfSignedOut } = await import("../auth/sign-out.js");

function renderLogin(client = new QueryClient()) {
  render(
    <QueryClientProvider client={client}>
      <LoginScreen />
    </QueryClientProvider>,
  );
  return client;
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.search.redirect = undefined;
  mocks.search.company = undefined;
});

afterEach(() => {
  for (const person of sessionStore.getPeople()) sessionStore.forgetPerson(person);
  cleanup();
});

const inAMinute = () => new Date(Date.now() + 60_000).toISOString();

/** Someone who signed in on this phone and signed out again. */
function wasHere(username: string, displayName?: string, company = { slug: "sotrafret", name: "Sotrafret SA" }) {
  const identity = { username, workspaceSlug: company.slug };
  sessionStore.save({ ...identity, token: `old-${username}`, expiresAt: inAMinute() });
  if (displayName !== undefined) sessionStore.namePerson(identity, { displayName, workspaceName: company.name });
  sessionStore.logout(identity);
}

function signsIn(username: string, workspaceSlug = "sotrafret") {
  mocks.login.mockResolvedValue({ ok: true, session: { username, workspaceSlug, token: `new-${username}`, expiresAt: inAMinute() } });
}

describe("login form", () => {
  it("reports an empty field through the form's own message, without calling the API", async () => {
    const user = userEvent.setup();
    renderLogin();

    await user.type(screen.getByLabelText("Company code"), "sotrafret");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() =>
      expect(screen.getAllByText("This field is required.")).toHaveLength(2),
    );
    expect(mocks.login).not.toHaveBeenCalled();
    // The message belongs to the field it describes.
    expect(screen.getByLabelText("Username").getAttribute("aria-invalid")).toBe(
      "true",
    );
  });

  it("shows a rejected sign-in as a localized banner and clears the PIN", async () => {
    mocks.login.mockResolvedValue({ ok: false, code: "AUTH_FAILED" });
    const user = userEvent.setup();
    renderLogin();

    await user.type(screen.getByLabelText("Company code"), "sotrafret");
    await user.type(screen.getByLabelText("Username"), "amina");
    const pin = screen.getByLabelText("PIN code");
    await user.type(pin, "1234");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    const banner = await screen.findByRole("alert");
    expect(banner.textContent).toContain(
      "Incorrect company code, username or PIN.",
    );
    expect((pin as HTMLInputElement).value).toBe("");
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("saves the session, forgets reads from any earlier session, and lands on the home screen", async () => {
    mocks.login.mockResolvedValue({
      ok: true,
      session: {
        username: "amina",
        workspaceSlug: "sotrafret",
        token: "token",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    });
    const user = userEvent.setup();
    const client = new QueryClient();
    // An expired session never signed out: its profile is still cached.
    client.setQueryData(["ws", "sotrafret", "me"], { role: "ADMIN" });
    renderLogin(client);

    await user.type(screen.getByLabelText("Company code"), "sotrafret");
    await user.type(screen.getByLabelText("Username"), "amina");
    await user.type(screen.getByLabelText("PIN code"), "1234");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({ href: "/" }),
    );
    expect(client.getQueryData(["ws", "sotrafret", "me"])).toBeUndefined();
    expect(mocks.login).toHaveBeenCalledWith({
      workspaceSlug: "sotrafret",
      username: "amina",
      pin: "1234",
    });
  });

  it.each([
    ["the member whose session ended returns to the kept page", "amina", "/finance/entries"],
    ["someone else starts on the home screen", "herve", "/"],
  ])("after a 401 %s", async (_case, username, landing) => {
    sessionStore.save({
      username: "amina",
      workspaceSlug: "sotrafret",
      token: "revoked",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    endSessionIfSignedOut(new QueryClient(), "MEMBERS_401");
    mocks.search.redirect = "/finance/entries";
    mocks.login.mockResolvedValue({
      ok: true,
      session: { username, workspaceSlug: "sotrafret", token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() },
    });
    const user = userEvent.setup();
    renderLogin();

    if (username !== "amina") {
      await user.click(screen.getByRole("button", { name: "Someone else" }));
      await user.type(screen.getByLabelText("Username"), username);
    }
    await user.type(screen.getByLabelText("PIN code"), "1234");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ href: landing }));
  });

  it.each([
    [24 * 3600, "Try again in 24 hours,"],
    [3601, "Try again in 2 hours,"],
    [3600, "Try again in 1 hour,"],
    [3540, "Try again in 59 minutes,"],
    [61, "Try again in 2 minutes"],
    [60, "Try again in 1 minute,"],
    [5, "Try again in 1 minute,"],
  ])("says how long a lock lasts (%i s) and that an administrator can reset the PIN", async (seconds, wait) => {
    mocks.login.mockResolvedValue({ ok: false, code: "AUTH_LOCKED", retryAfterSeconds: seconds });
    const user = userEvent.setup();
    renderLogin();

    await user.type(screen.getByLabelText("Company code"), "sotrafret");
    await user.type(screen.getByLabelText("Username"), "amina");
    await user.type(screen.getByLabelText("PIN code"), "1234");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    const banner = await screen.findByRole("alert");
    expect(banner.textContent).toContain(wait);
    expect(banner.textContent).toContain("ask an administrator to reset your PIN");
  });

  it("says when a new phone may try again, and that a known one still works, while the company waits", async () => {
    mocks.login.mockResolvedValue({ ok: false, code: "AUTH_TOO_MANY_ATTEMPTS", retryAfterSeconds: 1500 });
    const user = userEvent.setup();
    renderLogin();

    await user.type(screen.getByLabelText("Company code"), "sotrafret");
    await user.type(screen.getByLabelText("Username"), "amina");
    await user.type(screen.getByLabelText("PIN code"), "1234");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    const banner = await screen.findByRole("alert");
    expect(banner.textContent).toContain("On this phone, try again in 25 minutes.");
    expect(banner.textContent).toContain("a phone you have already signed in on still works");
  });

  it("says the last session ended when a 401 sent the member here", () => {
    sessionStore.save({
      username: "amina",
      workspaceSlug: "sotrafret",
      token: "revoked",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    endSessionIfSignedOut(new QueryClient(), "MEMBERS_401");
    renderLogin();
    expect(screen.getByRole("status").textContent).toBe("Your session has ended. Sign in again.");
    clearSessionEndedNotice();
  });

  it("shows the PIN on request and hides it again", async () => {
    const user = userEvent.setup();
    renderLogin();
    const pin = screen.getByLabelText<HTMLInputElement>("PIN code");
    await user.type(pin, "1234");
    expect(pin.type).toBe("password");

    await user.click(screen.getByRole("button", { name: "Show the PIN" }));
    expect(pin.type).toBe("text");
    expect(pin.value).toBe("1234");

    await user.click(screen.getByRole("button", { name: "Hide the PIN" }));
    expect(pin.type).toBe("password");
  });

  it("shows no session notice on an ordinary visit", () => {
    renderLogin();
    expect(screen.queryByText("Your session has ended. Sign in again.")).toBeNull();
  });
});

describe("the people this phone knows", () => {
  it("asks who, then only for that person's PIN", async () => {
    wasHere("amina", "Amina Bello");
    wasHere("herve", "Hervé Talla");
    signsIn("amina");
    const user = userEvent.setup();
    renderLogin();

    expect(screen.getByRole("heading", { name: "Who are you?" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Sotrafret SA" })).toBeTruthy();
    expect(screen.queryByLabelText("PIN code")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Amina Bello" }));
    expect(screen.queryByLabelText("Company code")).toBeNull();
    expect(screen.queryByLabelText("Username")).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText("PIN code"));
    await user.keyboard("1234{Enter}");

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ href: "/" }));
    expect(mocks.login).toHaveBeenCalledWith({ workspaceSlug: "sotrafret", username: "amina", pin: "1234" });
  });

  it("goes straight to the PIN when only one person uses the phone", () => {
    wasHere("amina", "Amina Bello");
    renderLogin();
    expect(screen.getByText("Amina Bello")).toBeTruthy();
    expect(screen.getByLabelText("PIN code")).toBeTruthy();
  });

  it("drops a wrong PIN and its message when another name is chosen", async () => {
    wasHere("amina", "Amina Bello");
    wasHere("herve", "Hervé Talla");
    mocks.login.mockResolvedValue({ ok: false, code: "AUTH_INVALID_CREDENTIALS" });
    const user = userEvent.setup();
    renderLogin();

    await user.click(screen.getByRole("button", { name: "Hervé Talla" }));
    await user.type(screen.getByLabelText("PIN code"), "1234{Enter}");
    expect((await screen.findByRole("alert")).textContent).toContain("Sign-in refused. Check your PIN.");
    await user.click(screen.getByRole("button", { name: "Back to the names" }));
    await user.click(screen.getByRole("button", { name: "Amina Bello" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>("PIN code").value).toBe("");
  });

  it("tells two people with one name apart by their username", () => {
    wasHere("awa", "Awa Ndongo");
    wasHere("awa2", "Awa Ndongo");
    wasHere("herve", "Hervé Talla");
    renderLogin();
    expect(screen.getByText("awa2")).toBeTruthy();
    expect(screen.getByText("awa")).toBeTruthy();
    expect(screen.queryByText("herve")).toBeNull();
  });

  it("shows the username of someone whose name the phone never received, under each company", () => {
    wasHere("amina");
    wasHere("awa", "Awa Ndongo", { slug: "voyage-plus", name: "Voyage Plus" });
    renderLogin();
    expect(screen.getByRole("button", { name: "amina" })).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["Voyage Plus", "sotrafret"]);
  });

  it("removes people from the phone, and asks for a username once nobody is left", async () => {
    wasHere("amina", "Amina Bello");
    wasHere("herve", "Hervé Talla");
    const user = userEvent.setup();
    renderLogin();

    await user.click(screen.getByRole("button", { name: "Remove a name from the list" }));
    expect(screen.getByRole("heading", { name: "Who do you want to remove?" })).toBeTruthy();
    // Only the bin removes: a tap on the name itself must not.
    expect(screen.queryByRole("button", { name: "Hervé Talla" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Remove Hervé Talla" }));
    expect(sessionStore.getPeople().map((person) => person.username)).toEqual(["amina"]);
    // One removal at a time: the names sign in again straight afterwards.
    expect(screen.getByRole("button", { name: "Amina Bello" })).toBeTruthy();
    expect(screen.queryByText("Hervé Talla")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Remove a name from the list" }));
    await user.click(screen.getByRole("button", { name: "Remove Amina Bello" }));
    expect(screen.getByLabelText("Username")).toBeTruthy();
    expect(mocks.login).not.toHaveBeenCalled();
  });

  it("lists people by name, so a name keeps its place whoever signed in last", () => {
    wasHere("herve", "Hervé Talla");
    wasHere("amina", "Amina Bello");
    wasHere("jean", "Jean Fotso");
    renderLogin();

    const names = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(names.map((name) => ["Amina Bello", "Hervé Talla", "Jean Fotso"].find((known) => name?.includes(known)))).toEqual([
      "Amina Bello",
      "Hervé Talla",
      "Jean Fotso",
    ]);
  });

  it("does not open the page a removed person left for whoever signs in next", async () => {
    wasHere("amina", "Amina Bello");
    mocks.search.redirect = "/finance/entries";
    signsIn("herve");
    const user = userEvent.setup();
    renderLogin();

    await user.click(screen.getByRole("button", { name: "Someone else" }));
    await user.click(screen.getByRole("button", { name: "Back to the names" }));
    await user.click(screen.getByRole("button", { name: "Remove a name from the list" }));
    await user.click(screen.getByRole("button", { name: "Remove Amina Bello" }));
    await user.type(screen.getByLabelText("Username"), "herve");
    await user.type(screen.getByLabelText("PIN code"), "1234{Enter}");
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ href: "/" }));
  });

  it("ends the earlier person's session on the server when someone else signs in", async () => {
    // Signed in from another tab while this one showed the sign-in screen.
    sessionStore.save({ username: "amina", workspaceSlug: "sotrafret", token: "still-open", expiresAt: inAMinute() });
    signsIn("herve");
    const user = userEvent.setup();
    renderLogin();

    await user.click(screen.getByRole("button", { name: "Someone else" }));
    await user.type(screen.getByLabelText("Username"), "herve");
    await user.type(screen.getByLabelText("PIN code"), "1234{Enter}");

    await waitFor(() => expect(mocks.logout).toHaveBeenCalledWith("still-open"));
    expect(sessionStore.getSession({ username: "amina", workspaceSlug: "sotrafret" })).toBeUndefined();
    expect(sessionStore.getActive()?.token).toBe("new-herve");
  });

  it("says who can give a new PIN", async () => {
    wasHere("amina", "Amina Bello");
    const user = userEvent.setup();
    renderLogin();
    await user.click(screen.getByRole("button", { name: "Forgot your PIN?" }));
    expect(screen.getByText(/Ask your branch's administrator or a Director/)).toBeTruthy();
  });
});

describe("a company's sign-in link", () => {
  it("fills in the company, by its code: the link cannot say its name", async () => {
    mocks.search.company = "sotrafret";
    signsIn("amina");
    const user = userEvent.setup();
    renderLogin();

    expect(screen.queryByLabelText("Company code")).toBeNull();
    expect(screen.getByText("sotrafret")).toBeTruthy();
    await user.type(screen.getByLabelText("Username"), " amina ");
    await user.type(screen.getByLabelText("PIN code"), "1234{Enter}");
    await waitFor(() => expect(mocks.login).toHaveBeenCalledWith({ workspaceSlug: "sotrafret", username: "amina", pin: "1234" }));
  });

  it("offers only the people of that company", () => {
    wasHere("amina", "Amina Bello");
    wasHere("herve", "Hervé Talla");
    wasHere("awa", "Awa Ndongo", { slug: "voyage-plus", name: "Voyage Plus" });
    mocks.search.company = "sotrafret";
    renderLogin();
    expect(screen.getByRole("button", { name: "Amina Bello" })).toBeTruthy();
    expect(screen.queryByText("Awa Ndongo")).toBeNull();
  });

  it("lets someone from another company type theirs, in any case", async () => {
    mocks.search.company = "sotrafret";
    mocks.login.mockResolvedValue({ ok: false, code: "AUTH_INVALID_CREDENTIALS" });
    const user = userEvent.setup();
    renderLogin();

    await user.click(screen.getByRole("button", { name: "Another company" }));
    await user.type(screen.getByLabelText("Company code"), "Voyage-Plus ");
    await user.type(screen.getByLabelText("Username"), "awa");
    await user.type(screen.getByLabelText("PIN code"), "1234{Enter}");
    await waitFor(() => expect(mocks.login).toHaveBeenCalledWith({ workspaceSlug: "voyage-plus", username: "awa", pin: "1234" }));
    // The company code was typed, so the message names it too.
    expect((await screen.findByRole("alert")).textContent).toContain("Incorrect company code, username or PIN.");
  });
});

describe("first sign-in", () => {
  it("sends a member whose PIN someone else set to choose their own, taking the kept page along", async () => {
    mocks.search.redirect = "/finance/entries";
    mocks.login.mockResolvedValue({
      ok: true,
      session: { username: "amina", workspaceSlug: "sotrafret", token: "t1", expiresAt: "2099-01-01T00:00:00Z", pinChangeRequired: true },
    });
    const user = userEvent.setup();
    renderLogin();

    await user.type(screen.getByLabelText("Company code"), "sotrafret");
    await user.type(screen.getByLabelText("Username"), "amina");
    await user.type(screen.getByLabelText("PIN code"), "4821");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ to: "/choose-pin", search: { redirect: "/finance/entries" } }));
    expect(sessionStore.getActive()?.pinChangeRequired).toBe(true);
  });
});
