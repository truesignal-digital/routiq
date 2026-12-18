// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { ChangeMyPinForm, changeMyPinForm } from "./ChangeMyPinForm.js";

async function fill(user: ReturnType<typeof userEvent.setup>, values: { current: string; next: string; again: string }) {
  await user.type(screen.getByLabelText(/^Current PIN/), values.current);
  await user.type(screen.getByLabelText(/^New PIN(?! again)/), values.next);
  await user.type(screen.getByLabelText(/^New PIN again/), values.again);
  const typed = [/^Current PIN/, /^New PIN(?! again)/, /^New PIN again/].map(
    (label) => (screen.getByLabelText(label) as HTMLInputElement).value,
  );
  expect(typed).toEqual([values.current, values.next, values.again]);
}

describeCommandForm("ChangeMyPinForm", {
  command: "change-my-pin",
  render: ({ client, onDismiss }) => <ChangeMyPinForm kind="quick-entry" client={client} onDismiss={onDismiss} />,
  opened: () => {
    for (const label of [/^Current PIN/, /^New PIN(?! again)/, /^New PIN again/]) {
      const input = screen.getByLabelText(label) as HTMLInputElement;
      expect(input.type).toBe("password");
      expect(input.value).toBe("");
    }
  },
  fill: (user) => fill(user, { current: "4821", next: "905173", again: "905173" }),
  // The repeat stays on the device.
  payload: { currentPin: "4821", newPin: "905173" },
  refusal: "CURRENT_PIN_INCORRECT",
});

describe("change my PIN form", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  function open() {
    const client = fakeClient();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChangeMyPinForm kind="quick-entry" client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    return { client, user: userEvent.setup() };
  }

  it("sends nothing when the two new PINs differ, and says so on the repeat", async () => {
    const { client, user } = open();
    await fill(user, { current: "4821", next: "905173", again: "905174" });
    await user.click(screen.getByRole("button", { name: "Change PIN" }));
    expect((await screen.findAllByText("The two new PINs do not match.")).length).toBeGreaterThan(0);
    expect(client.seen).toHaveLength(0);
  });

  it("sends nothing when the new PIN is the current one", async () => {
    const { client, user } = open();
    await fill(user, { current: "4821", next: "4821", again: "4821" });
    await user.click(screen.getByRole("button", { name: "Change PIN" }));
    expect((await screen.findAllByText("Choose a PIN different from the current one.")).length).toBeGreaterThan(0);
    expect(client.seen).toHaveLength(0);
  });

  it("holds the new PIN to the contract's four digits", async () => {
    const { client, user } = open();
    await fill(user, { current: "4821", next: "123", again: "123" });
    await user.click(screen.getByRole("button", { name: "Change PIN" }));
    await waitFor(() => expect(screen.getByLabelText(/^New PIN(?! again)/).getAttribute("aria-invalid")).toBe("true"));
    expect(client.seen).toHaveLength(0);
  });

  it("outputs the contract payload alone", () => {
    expect(changeMyPinForm.parse({ currentPin: "4821", newPin: "905173", confirmPin: "905173" })).toEqual({
      currentPin: "4821",
      newPin: "905173",
    });
  });
});
