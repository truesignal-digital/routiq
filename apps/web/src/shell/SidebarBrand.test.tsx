// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompanyLogo } from "@routiq/contracts";
import { sessionStore } from "../auth/store.js";
import { SidebarProvider } from "../components/ui/sidebar.js";
import { i18n } from "../i18n/index.js";
import { LOGO } from "../test/company.js";

const me = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("../auth/me.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth/me.js")>()),
  useMeContext: () => me.value,
}));
const { SidebarBrand } = await import("./SidebarBrand.js");

const NGWA = { username: "awa", workspaceSlug: "ngwa" };
const OTHER = { username: "awa", workspaceSlug: "other" };
const expiresAt = new Date(Date.now() + 60_000).toISOString();
const member = (companyLogo?: CompanyLogo, workspaceName = "Transports Ngwa") => ({
  workspaceName,
  role: "DRIVER",
  enabledModules: ["CORE"],
  ...(companyLogo === undefined ? {} : { companyLogo }),
});

let read: ReturnType<typeof vi.fn>;

beforeAll(async () => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  await i18n.changeLanguage("fr-CM");
});
beforeEach(() => {
  localStorage.clear();
  sessionStore.save({ ...NGWA, token: "ngwa-token", expiresAt });
  read = vi.fn(async () => new Response(new Blob([new Uint8Array(4)], { type: "image/webp" })));
  vi.stubGlobal("fetch", read);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStore.logout(NGWA);
  sessionStore.logout(OTHER);
});
afterAll(() => localStorage.clear());

function show(value: unknown, { collapsed = false, queryClient = new QueryClient() } = {}) {
  me.value = value;
  const root = createRootRoute({
    component: () => (
      <SidebarProvider defaultOpen={!collapsed}>
        <SidebarBrand />
      </SidebarProvider>
    ),
  });
  const router = createRouter({ routeTree: root, history: createMemoryHistory() });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return queryClient;
}
const brand = () => screen.findByRole("link");
const routiqMark = (link: HTMLElement) => link.querySelector("svg");

describe("the sidebar's logo (#889)", () => {
  it("is ROUTIQ's own for a company without one, with no other line", async () => {
    show(member());
    const link = await brand();
    expect(routiqMark(link)).not.toBeNull();
    expect(link.textContent).not.toContain("par");
    expect(read).not.toHaveBeenCalled();
  });

  it("is the company's, at its own shape, with \"par ROUTIQ\" beside it", async () => {
    show(member(LOGO));
    await waitFor(() => expect(screen.getByRole("img", { name: "Transports Ngwa" }).tagName).toBe("IMG"));
    const shown = screen.getByRole("img", { name: "Transports Ngwa" });
    expect([shown.getAttribute("width"), shown.getAttribute("height")]).toEqual(["130", "26"]);
    expect((await brand()).textContent).toContain("par ROUTIQ");
  });

  it("holds the logo's place while it loads, so nothing moves when it comes", async () => {
    read.mockReturnValue(new Promise(() => {}));
    show(member(LOGO));
    const place = await screen.findByRole("img", { name: "Transports Ngwa" });
    expect(place.tagName).toBe("SPAN");
    expect([place.style.width, place.style.height]).toEqual(["130px", "26px"]);
  });

  it("writes the company's name beside a square logo", async () => {
    show(member({ ...LOGO, width: 512, height: 512 }));
    expect((await brand()).textContent).toContain("Transports Ngwa");
  });

  it("shows the company's initial, never a broken picture, when the logo cannot be read", async () => {
    read.mockResolvedValue(new Response(null, { status: 404 }));
    show(member(LOGO), { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) });
    await waitFor(() => expect(document.querySelector("[data-slot=company-initial]")?.textContent).toBe("T"));
    expect(document.querySelector("img")).toBeNull();
  });

  it("keeps a square logo on the collapsed rail, and the initial where a wide one has no room", async () => {
    show(member({ ...LOGO, width: 512, height: 512 }), { collapsed: true });
    expect(await screen.findByRole("img", { name: "Transports Ngwa" })).toBeTruthy();
    expect((await brand()).textContent).toBe("");
    cleanup();

    show(member(LOGO), { collapsed: true });
    await brand();
    expect(document.querySelector("[data-slot=company-initial]")?.getAttribute("aria-label")).toBe("Transports Ngwa");
  });

  it("does not flash ROUTIQ's logo while a company known to have its own loads", async () => {
    show(undefined);
    expect(routiqMark(await brand())).not.toBeNull();
    cleanup();

    show(member(LOGO));
    await brand();
    cleanup();
    show(undefined);
    expect(routiqMark(await brand())).toBeNull();
  });

  it("asks again for another company, so one never sees the other's kept logo", async () => {
    const queryClient = show(member(LOGO));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    cleanup();

    sessionStore.logout(NGWA);
    sessionStore.save({ ...OTHER, token: "other-token", expiresAt });
    read.mockResolvedValue(new Response(null, { status: 404 }));
    queryClient.setDefaultOptions({ queries: { retry: false } });
    show(member(LOGO, "Autre société"), { queryClient });
    await waitFor(() => expect(document.querySelector("[data-slot=company-initial]")?.textContent).toBe("A"));
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[1]?.[1]).toMatchObject({ headers: { authorization: "Bearer other-token" } });
    expect(document.querySelector("img")).toBeNull();
  });
});
