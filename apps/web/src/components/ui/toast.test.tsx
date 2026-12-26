// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { i18n } from "../../i18n/index.js";
import { notifyCommandSuccess } from "../../lib/notify.js";
import { Sheet, SheetContent, SheetTitle } from "./sheet.js";
import { Toaster } from "./toast.js";

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

afterEach(cleanup);

describe("toast surface", () => {
  it("shows a notify title and its warning lines in the mounted viewport", async () => {
    render(<Toaster />);

    act(() => {
      notifyCommandSuccess("finance", "approved", ["LATE_POSTING"]);
    });

    await waitFor(() => expect(screen.getByText("Entry approved. It is now counted.")).toBeDefined());
    expect(
      screen.getByText(
        "The month of this date is closed, so the entry counts in the current month. It keeps its own date.",
      ),
    ).toBeDefined();
  });

  it("localizes the dismiss control rather than shipping English", async () => {
    render(<Toaster />);

    act(() => {
      notifyCommandSuccess("assets", "registered");
    });

    await waitFor(() => expect(screen.getByText("Asset registered")).toBeDefined());
    // Base UI keeps the control out of the a11y tree until the toast is focused,
    // so the label has to be read off the element rather than queried by role.
    const closeLabel = () =>
      document
        .querySelector<HTMLElement>('[data-slot="toast-close"]')
        ?.getAttribute("aria-label");

    expect(closeLabel()).toBe("Close");

    // The label comes from the catalog, not the vendored file's English.
    await i18n.changeLanguage("fr-CM");
    await waitFor(() => expect(closeLabel()).toBe(i18n.t("common.close")));
    expect(closeLabel()).not.toBe("Close");
    await i18n.changeLanguage("en");
  });

  it("anchors the viewport at the top on a phone and bottom-right from md up", () => {
    render(<Toaster />);

    act(() => {
      notifyCommandSuccess("finance", "locked");
    });

    const viewport = document.querySelector<HTMLElement>(
      '[data-slot="toast-viewport"]',
    );
    expect(viewport).not.toBeNull();
    // A phone's bottom edge belongs to the bottom bar and the floating action bars.
    expect(viewport!.className).toContain("top-[calc(0.5rem+env(safe-area-inset-top))]");
    expect(viewport!.className).not.toMatch(/(^|\s)bottom-/);
    expect(viewport!.className).toContain("toast-low:top-auto");
    expect(viewport!.className).toContain("md:toast-low:bottom-4");
    expect(viewport!.className).toContain("sm:right-4");
    expect(viewport!.className).toContain("sm:left-auto");
  });

  it("stands above an open sheet and beside a side panel, not on its main button", () => {
    render(
      <>
        <Toaster />
        <Sheet open>
          <SheetContent>
            <SheetTitle>Record</SheetTitle>
          </SheetContent>
        </Sheet>
      </>,
    );

    const layer = (slot: string) =>
      Number(/(?:^|\s)z-(\d+)/.exec(document.querySelector(`[data-slot="${slot}"]`)!.className)?.[1]);
    expect(layer("toast-viewport")).toBeGreaterThan(layer("sheet-content"));
    expect(layer("toast-viewport")).toBeGreaterThan(layer("sheet-overlay"));
    expect(document.querySelector('[data-slot="toast-viewport"]')!.className).toContain(
      "md:in-[body:has([data-slot=sheet-content][data-side=right]:not([data-ending-style]))]:right-[calc(440px+1rem)]",
    );
  });
});
