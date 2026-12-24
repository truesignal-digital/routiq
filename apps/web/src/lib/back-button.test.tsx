// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createBrowserHistory } from "@tanstack/react-router";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FormDialog, FormDialogHeader, FormHostBack } from "../components/command-form.js";
import { i18n } from "../i18n/index.js";
import { connectBackButton } from "./back-button.js";

/** A form opened from a list, as Action opens one. */
function Page() {
  const [step, setStep] = useState<"closed" | "list" | "form">("closed");
  return (
    <>
      <button type="button" onClick={() => setStep("list")}>
        Open
      </button>
      {step !== "closed" && (
        <FormDialog onClose={() => setStep("closed")}>
          {step === "list" ? (
            <>
              <FormDialogHeader title="The list" />
              <button type="button" onClick={() => setStep("form")}>
                Choose
              </button>
            </>
          ) : (
            <FormHostBack back={{ label: "The list", onBack: () => setStep("list") }}>
              <FormDialogHeader title="The form" />
              <input aria-label="Amount" />
            </FormHostBack>
          )}
        </FormDialog>
      )}
    </>
  );
}

const pressBack = () => act(async () => window.history.back());

describe("the phone's Back button", () => {
  let history: ReturnType<typeof createBrowserHistory>;
  let disconnect: () => void;

  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });
  afterAll(async () => {
    await i18n.changeLanguage("fr-CM");
  });
  beforeEach(() => {
    history = createBrowserHistory();
    disconnect = connectBackButton(history);
  });
  afterEach(() => {
    cleanup();
    disconnect();
    history.destroy();
    window.history.replaceState({}, "", "/");
  });

  it("goes back from the form to the list, then closes the window, then leaves the page", async () => {
    history.push("/finance");
    history.flush();
    render(<Page />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    await userEvent.click(screen.getByRole("button", { name: "Choose" }));
    expect(screen.getByRole("dialog", { name: "The form" })).toBeTruthy();

    await pressBack();
    expect(await screen.findByRole("dialog", { name: "The list" })).toBeTruthy();
    await waitFor(() => expect(window.location.pathname).toBe("/finance"));

    await pressBack();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(window.location.pathname).toBe("/finance"));

    await pressBack();
    await waitFor(() => expect(window.location.pathname).toBe("/"));
  });

  it("asks before it drops what was typed, and Back on that question keeps the form", async () => {
    history.push("/finance");
    history.flush();
    render(<Page />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    await userEvent.click(screen.getByRole("button", { name: "Choose" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Amount" }), "5000");

    await pressBack();
    expect(await screen.findByRole("button", { name: "Keep editing" })).toBeTruthy();
    await waitFor(() => expect(window.location.pathname).toBe("/finance"));

    await pressBack();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Keep editing" })).toBeNull());
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Amount" }).value).toBe("5000");
    await waitFor(() => expect(window.location.pathname).toBe("/finance"));
  });

  it("closes the window rather than the app on the first page of a visit", async () => {
    expect(history.canGoBack()).toBe(false);
    render(<Page />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));

    await pressBack();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(history.canGoBack()).toBe(true);
  });
});
