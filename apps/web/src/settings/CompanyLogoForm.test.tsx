// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { companySettings, LOGO } from "../test/company.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { CompanyLogoForm } from "./CompanyLogoForm.js";

const sessionIdentity = { username: "awa", workspaceSlug: "ngwa" };
const settings = companySettings();

beforeEach(() => {
  sessionStore.save({ ...sessionIdentity, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
});
afterEach(() => sessionStore.logout(sessionIdentity));

const picture = (type = "image/png", bytes = 20) => new File([new Uint8Array(bytes)], "logo.png", { type });
const field = (name: string) => screen.getByLabelText(new RegExp(name)) as HTMLInputElement;
const uploaded = () => vi.fn(async () => ({ ok: true as const, artifactId: "unused" }));

describeCommandForm("CompanyLogoForm", {
  command: "set-company-logo",
  render: ({ client, onDismiss }) => (
    <CompanyLogoForm settings={settings} client={client} upload={uploaded() as never} onDismiss={onDismiss} />
  ),
  opened: () => expect(screen.getByText("Choose a file")).toBeTruthy(),
  fill: (user) => user.upload(field("File"), picture()),
  payload: { artifactId: expect.any(String) },
  refusal: "COMPANY_LOGO_FORMAT",
});

describe("the company's logo (#350, #889)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  function open(upload: ReturnType<typeof vi.fn>, client = fakeClient(), logo: typeof LOGO | null = null) {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CompanyLogoForm
          settings={{ ...settings, logo }}
          client={client}
          upload={upload as never}
          onDismiss={vi.fn()}
        />
      </QueryClientProvider>,
    );
    return { client, user: userEvent.setup({ applyAccept: false }) };
  }
  const save = () => screen.getByRole("button", { name: "Save logo" });

  it("sends the file as a logo, then names it at the version on screen", async () => {
    const upload = uploaded();
    const { client, user } = open(upload, fakeClient(), LOGO);
    expect(screen.getByRole("heading", { name: "Replace the logo" })).toBeTruthy();
    const file = picture();
    await user.upload(field("File"), file);
    await user.click(save());
    await waitFor(() => expect(client.seen).toHaveLength(1));
    const [artifactId, sent, , , , purpose] = upload.mock.calls[0] as unknown as unknown[];
    expect(sent).toBe(file);
    expect(purpose).toBe("COMPANY_LOGO");
    expect(client.seen[0]).toMatchObject({ payload: { artifactId }, envelope: { expectedVersion: 7 } });
  });

  it.each([
    ["an SVG", picture("image/svg+xml"), "errors.COMPANY_LOGO_FORMAT"],
    ["a file over the limit", picture("image/png", 2_000_001), "errors.COMPANY_LOGO_TOO_LARGE"],
  ])("refuses %s before anything is sent", async (_what, file, message) => {
    const upload = uploaded();
    const { client, user } = open(upload);
    await user.upload(field("File"), file);
    await user.click(save());
    expect((await screen.findAllByText(i18n.t(message))).length).toBeGreaterThan(0);
    expect(upload).not.toHaveBeenCalled();
    expect(client.seen).toEqual([]);
  });

  it("says a file that only claims to be a picture is no logo, and saves nothing", async () => {
    const upload = vi.fn(async () => ({ ok: false as const, code: "UNSUPPORTED_MEDIA_TYPE" }));
    const { client, user } = open(upload);
    await user.upload(field("File"), picture());
    await user.click(save());
    expect(await screen.findByText(i18n.t("errors.COMPANY_LOGO_FORMAT"))).toBeTruthy();
    expect(client.seen).toEqual([]);
  });

  it("does not send the file twice when only the save failed", async () => {
    const upload = uploaded();
    const { client, user } = open(upload, fakeClient({ ok: false, code: "NETWORK_ERROR" }));
    await user.upload(field("File"), picture());
    await user.click(save());
    await waitFor(() => expect(client.seen).toHaveLength(1));
    await user.click(await screen.findByRole("button", { name: /Save logo|Try again/ }));
    await waitFor(() => expect(client.seen).toHaveLength(2));
    expect(upload).toHaveBeenCalledTimes(1);
  });
});
