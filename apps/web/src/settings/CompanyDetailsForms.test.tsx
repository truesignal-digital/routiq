// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { companySettings, LOGO } from "../test/company.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { CompanyNameForm, RemoveLogoForm } from "./CompanyDetailsForms.js";

const sessionIdentity = { username: "awa", workspaceSlug: "ngwa" };
const settings = companySettings();

beforeEach(() => {
  sessionStore.save({ ...sessionIdentity, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
});
afterEach(() => sessionStore.logout(sessionIdentity));

const field = (name: string) => screen.getByLabelText(new RegExp(name)) as HTMLInputElement;

describeCommandForm("CompanyNameForm", {
  command: "update-company-details",
  render: ({ client, onDismiss }) => <CompanyNameForm settings={settings} client={client} onDismiss={onDismiss} />,
  opened: () => expect(field("Name").value).toBe("Transports Ngwa"),
  empty: (user) => user.clear(field("Name")),
  fill: (user) => user.type(field("Name"), " SA"),
  payload: { name: "Transports Ngwa SA" },
});

describe("RemoveLogoForm (#889)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  it("removes it at the version on screen", async () => {
    const client = fakeClient();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RemoveLogoForm settings={{ ...settings, logo: LOGO }} client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Remove logo" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({ name: "remove-company-logo", payload: {}, envelope: { expectedVersion: 7 } });
  });
});
