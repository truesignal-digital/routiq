// @vitest-environment jsdom
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { NotificationItem } from "@routiq/contracts";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { MouseEventHandler, ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandClient } from "../commands/client.js";
import { i18n } from "../i18n/index.js";
import { NotificationBell } from "./NotificationBell.js";

const viewer = vi.hoisted(() => ({ role: "DIRECTOR" }));
vi.mock("../auth/me.js", () => ({ useMeContext: () => ({ role: viewer.role }) }));
vi.mock("../auth/store.js", () => ({
  sessionStore: { getToken: () => "token" },
  useActiveSession: () => ({ workspaceSlug: "demo" }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    search,
    children,
    onClick,
    ...props
  }: {
    to: string;
    search?: Record<string, string>;
    children?: ReactNode;
    onClick?: MouseEventHandler<HTMLAnchorElement>;
  }) => (
    <a
      href={search === undefined ? to : `${to}?${new URLSearchParams(search).toString()}`}
      {...props}
      onClick={(event) => {
        event.preventDefault();
        onClick?.(event);
      }}
    >
      {children}
    </a>
  ),
}));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ASSET = id(900);
const vehicle = { assetId: ASSET, assetCode: "VH003", number: 7, description: "Brake pads" };
const base = (n: number) => ({
  id: id(n),
  entityId: id(100 + n),
  status: "UNREAD" as const,
  createdAt: new Date(Date.now() - n * 3_600_000).toISOString(),
  actorName: "Mme Ngo",
});
const refusedEntry = (repair: { id: string; assetId: string } | null): NotificationItem => ({
  ...base(3),
  event: "ENTRY_REFUSED",
  facts: {
    number: "FE-2026-000012",
    direction: "EXPENSE",
    amountMinor: 62_000,
    currency: "XAF",
    categoryLabelFr: "Réparation",
    categoryLabelEn: "Repair",
    description: null,
    reason: "No receipt",
    repair,
  },
});
const waiting: NotificationItem = {
  ...base(1),
  event: "WORK_ORDER_WAITING",
  facts: { ...vehicle, amountMinor: 850_000, currency: "XAF" },
};
const refused: NotificationItem = {
  ...base(2),
  event: "REPAIR_REFUSED",
  facts: { ...vehicle, reason: "The truck still pulls left" },
};

let items: unknown[];
let sent: Array<{ name: string; payload: unknown }>;
let accept: boolean;
let listStatus: number;

/** The server's side: it holds the notices, and a command changes them. */
const client: CommandClient = {
  submit: async (submission) => {
    sent.push(submission as { name: string; payload: unknown });
    if (!accept) return { ok: false, code: "NETWORK_ERROR" } as Awaited<ReturnType<CommandClient["submit"]>>;
    const { notificationId, andOlder } = submission.payload as { notificationId: string; andOlder: boolean };
    const list = items as NotificationItem[];
    const from = list.findIndex((item) => item.id === notificationId);
    items = list.map((item, index) =>
      (andOlder ? index >= from : index === from) && item.status === "UNREAD" ? { ...item, status: "READ" } : item,
    );
    return {
      ok: true,
      outcome: { commandId: "c1", recordId: notificationId, rowVersion: 1, warnings: [], idempotentReplay: false },
    };
  },
};

function renderBell() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NotificationBell client={client} />
    </QueryClientProvider>,
  );
}

const goOffline = () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  window.dispatchEvent(new Event("offline"));
  // Query listens for that event only while a client is mounted.
  onlineManager.setOnline(false);
};
const bell = (name: string) => screen.findByRole("button", { name });
const openBell = async (name: string) => {
  await userEvent.click(await bell(name));
  return screen.findByRole("dialog", { name: "Notifications" });
};
const words = (element: HTMLElement) => element.textContent?.replace(/\s/g, " ");

beforeAll(async () => {
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});
beforeEach(() => {
  viewer.role = "DIRECTOR";
  items = [waiting, refused];
  sent = [];
  accept = true;
  listStatus = 200;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) =>
      path.endsWith("/count")
        ? Response.json({ unread: items.filter((item) => (item as NotificationItem).status === "UNREAD").length })
        : Response.json({ items }, { status: listStatus }),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

describe("NotificationBell (#756)", () => {
  it("counts what is unread, and asks for the list only when it opens", async () => {
    renderBell();
    await bell("Notifications, 2 unread");
    expect(vi.mocked(fetch).mock.calls.map(([path]) => path)).toEqual(["/v1/notifications/count"]);

    const panel = await openBell("Notifications, 2 unread");
    const rows = await within(panel).findAllByRole("listitem");
    expect(words(rows[0]!)).toContain("Work order to approve: VH003");
    expect(words(rows[0]!)).toContain("WO-0007 · 850 000 FCFA · Brake pads");
    expect(words(rows[0]!)).toContain("Sent by Mme Ngo, 1 hour ago");
    expect(words(rows[1]!)).toContain("Repair sent back to the workshop: VH003");
    expect(words(rows[1]!)).toContain("Reason: “The truck still pulls left”");
    expect(words(rows[1]!)).toContain("Sent back by Mme Ngo, 2 hours ago");
  });

  it("learns of a new notice within a minute while the page stays open", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderBell();
      await bell("Notifications, 2 unread");
      items = [{ ...waiting, id: id(8) }, ...items];
      await act(() => vi.advanceTimersByTimeAsync(55_000));
      await bell("Notifications, 3 unread");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows no number when nothing is unread", async () => {
    items = [];
    renderBell();
    const panel = await openBell("Notifications");
    expect(await within(panel).findByText("No notifications")).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: "Mark all as read" })).toBeNull();
  });

  it("opens the record, marks that notice alone as read, and closes", async () => {
    renderBell();
    const panel = await openBell("Notifications, 2 unread");
    const link = await within(panel).findByRole("link", { name: /Repair sent back/ });
    expect(link.getAttribute("href")).toBe(`/assets/${ASSET}/maintenance?panel=work_order%3A${id(102)}`);

    await userEvent.click(link);
    expect(sent).toMatchObject([
      { name: "mark-notifications-read", payload: { notificationId: refused.id, andOlder: false } },
    ]);
    await bell("Notifications, 1 unread");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("marks everything up to the newest one shown as read", async () => {
    renderBell();
    const panel = await openBell("Notifications, 2 unread");
    await userEvent.click(await within(panel).findByRole("button", { name: "Mark all as read" }));

    expect(sent).toMatchObject([{ payload: { notificationId: waiting.id, andOlder: true } }]);
    await waitFor(() => expect(within(panel).queryByText("Unread")).toBeNull());
    expect(within(panel).queryByRole("button", { name: "Mark all as read" })).toBeNull();
  });

  it("keeps the number and says so when the server did not take the mark", async () => {
    accept = false;
    renderBell();
    const panel = await openBell("Notifications, 2 unread");
    await userEvent.click(await within(panel).findByRole("button", { name: "Mark all as read" }));

    expect((await within(panel).findByRole("alert")).textContent).toContain("could not be marked as read");
    await waitFor(() => expect(within(panel).getAllByText("Unread")).toHaveLength(2));
  });

  it("says a settled notice needs nothing more, and sends nothing when it is opened", async () => {
    items = [{ ...waiting, status: "SETTLED" }];
    renderBell();
    const panel = await openBell("Notifications");
    const link = await within(panel).findByRole("link", { name: /Work order to approve/ });
    expect(words(link)).toContain("Nothing left to do · Sent by Mme Ngo");
    await userEvent.click(link);
    expect(sent).toEqual([]);
  });

  it("takes the workshop to the repair when its expense was refused, and Finance to the entry", async () => {
    items = [refusedEntry({ id: id(500), assetId: ASSET })];
    viewer.role = "TECHNICIAN";
    renderBell();
    let panel = await openBell("Notifications, 1 unread");
    expect((await within(panel).findByRole("link")).getAttribute("href")).toBe(
      `/assets/${ASSET}/maintenance?panel=work_order%3A${id(500)}`,
    );
    cleanup();

    viewer.role = "FINANCE";
    renderBell();
    panel = await openBell("Notifications, 1 unread");
    expect((await within(panel).findByRole("link")).getAttribute("href")).toBe(`/finance/entries/${id(103)}`);
  });

  it("says which document ends and when, and opens it on its vehicle", async () => {
    const facts = {
      assetId: ASSET,
      assetCode: "VH003",
      documentTypeLabelFr: "Assurance",
      documentTypeLabelEn: "Insurance",
      expiresAt: "2026-12-31",
    };
    items = [
      { ...base(1), actorName: null, facts, event: "DOCUMENT_LAST_DAY" },
      { ...base(2), actorName: null, facts, event: "DOCUMENT_EXPIRING" },
    ];
    renderBell();
    const [last, soon] = within(await openBell("Notifications, 2 unread")).getAllByRole("link");
    expect(words(last!)).toContain("End of validity: VH003Insurance · last valid day: 31 December 2026");
    expect(words(soon!)).toContain("Document to renew: VH003Insurance · expires on 31 December 2026");
    expect(last!.getAttribute("href")).toBe(`/assets/${ASSET}/documents?panel=document%3A${id(101)}`);
  });

  it("asks for a missing receipt where whoever recorded it can add it", async () => {
    items = [
      { ...refusedEntry({ id: id(50), assetId: ASSET }), event: "RECEIPT_MISSING", actorName: null },
    ];
    viewer.role = "TECHNICIAN";
    renderBell();
    const row = within(await openBell("Notifications, 1 unread")).getByRole("link");
    expect(words(row)).toContain("Missing receipt: 62");
    expect(row.getAttribute("href")).toBe(`/assets/${ASSET}/maintenance?panel=work_order%3A${id(50)}`);
  });

  it("still lets a reader with no page for the record mark it as read", async () => {
    items = [refusedEntry(null)];
    viewer.role = "TECHNICIAN";
    renderBell();
    const panel = await openBell("Notifications, 1 unread");
    await userEvent.click(await within(panel).findByRole("button", { name: /Expense rejected/ }));
    expect(sent).toMatchObject([{ payload: { notificationId: id(3), andOlder: false } }]);
    expect(screen.queryByRole("dialog")).not.toBeNull();
  });

  it("opens a waiting count's decision, and a refused count among the refused ones", async () => {
    const count = { itemName: "Oil filter", branchName: "Douala" };
    items = [
      { ...base(1), event: "COUNT_WAITING", facts: count },
      { ...base(2), event: "COUNT_REFUSED", facts: { ...count, reason: "Count again" } },
      { ...base(3), event: "COUNT_WAITING", status: "SETTLED", facts: count },
    ];
    renderBell();
    const panel = await openBell("Notifications, 2 unread");
    const links = await within(panel).findAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      `/stock/counts?branch=all&decide=${id(101)}`,
      "/stock/counts?branch=all&status=REJECTED",
      "/stock/counts?branch=all",
    ]);
  });

  it("keeps the keyboard on the panel, away from Mark all as read", async () => {
    renderBell();
    await openBell("Notifications, 2 unread");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // The second time the list is already there, and the button with it.
    (await bell("Notifications, 2 unread")).focus();
    await userEvent.keyboard("{Enter}");
    const panel = await screen.findByRole("dialog", { name: "Notifications" });
    await waitFor(() => expect(document.activeElement).toBe(panel));
    await userEvent.click(within(panel).getByRole("button", { name: "Mark all as read" }));
    await waitFor(() => expect(within(panel).queryByRole("button", { name: "Mark all as read" })).toBeNull());
    expect(document.activeElement).toBe(panel);
  });

  it("says it is offline instead of loading forever, and never claims there is nothing new", async () => {
    goOffline();
    renderBell();
    const panel = await openBell("Notifications, number not available");
    expect((await within(panel).findByRole("status")).textContent).toContain("You're offline");
  });

  it("says a list already read may be out of date once the connection drops", async () => {
    renderBell();
    const panel = await openBell("Notifications, 2 unread");
    await within(panel).findAllByRole("listitem");
    act(goOffline);
    expect((await within(panel).findByRole("status")).textContent).toBe("This list may be out of date.");
    expect(within(panel).getAllByRole("listitem")).toHaveLength(2);
  });

  it("leaves out a kind this version does not know", async () => {
    items = [{ ...waiting, id: id(9), event: "SOMETHING_NEW" }, refused];
    renderBell();
    const panel = await openBell("Notifications, 2 unread");
    expect(await within(panel).findAllByRole("listitem")).toHaveLength(1);
  });

  it("offers to try again when the list does not load", async () => {
    listStatus = 500;
    renderBell();
    const panel = await openBell("Notifications, 2 unread");
    expect((await within(panel).findByRole("alert")).textContent).toContain("could not be shown");
    listStatus = 200;
    await userEvent.click(within(panel).getByRole("button", { name: "Try again" }));
    expect(await within(panel).findAllByRole("listitem")).toHaveLength(2);
  });
});
