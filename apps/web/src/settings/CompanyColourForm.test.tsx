// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CompanyColour } from "@routiq/contracts";
import { i18n } from "../i18n/index.js";
import { companySettings } from "../test/company.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { CompanyColourForm } from "./CompanyColourForm.js";

const OFFERED: CompanyColour[] = [
  { hue: 160, shade: "STRONG" },
  { hue: 160, shade: "DEEP" },
  { hue: 160, shade: "SOFT" },
];

describeCommandForm("CompanyColourForm", {
  command: "set-company-colour",
  // A colour the current logo no longer offers: nothing is chosen when the form opens.
  render: ({ client, onDismiss }) => (
    <CompanyColourForm settings={companySettings({ colour: { hue: 250, shade: "STRONG" } })} offered={OFFERED} client={client} onDismiss={onDismiss} />
  ),
  opened: () => expect(screen.getAllByRole("radio")).toHaveLength(4),
  fill: (user) => user.click(screen.getByRole("radio", { name: "Dark green" })),
  payload: { colour: { hue: 160, shade: "DEEP" } },
  refusal: "VALIDATION_FAILED",
});

describe("choosing the company's colour (#889)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  function open(colour: CompanyColour | null, offered = OFFERED) {
    const client = fakeClient();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CompanyColourForm settings={companySettings({ colour })} offered={offered} client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    return client;
  }
  const save = () => screen.getByRole("button", { name: "Save colour" }) as HTMLButtonElement;

  it("opens on the colour in force and saves only another one", () => {
    open(null);
    expect((screen.getByRole("radio", { name: "ROUTIQ colours" }) as HTMLInputElement).checked).toBe(true);
    expect(save().disabled || save().getAttribute("aria-disabled") === "true").toBe(true);
  });

  it("always offers ROUTIQ's colours, even when the logo behind the colour is gone", async () => {
    const client = open({ hue: 250, shade: "STRONG" }, []);
    await userEvent.click(screen.getByRole("radio", { name: "ROUTIQ colours" }));
    await userEvent.click(save());
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({ payload: { colour: null }, envelope: { expectedVersion: 7 } });
  });
});
