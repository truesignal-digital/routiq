// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandClient } from "../commands/instance.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { openSelect } from "../test-select.js";
import { ChooseFile } from "./ChooseFile.js";
import { ImportsScreen } from "./ImportsScreen.js";

const me = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("../auth/me.js", async (original) => ({ ...(await original<object>()), useMeContext: () => me.value }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  Link: ({ to, params, children }: { to: string; params?: { importId: string }; children?: ReactNode }) => (
    <a href={to.replace("$importId", params?.importId ?? "")}>{children}</a>
  ),
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
}));

const identity = { username: "imports-test", workspaceSlug: "imports-test" };
const wrap = (children: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>);

function show(kinds: { code: string; moduleOn: boolean }[], role = "DIRECTOR") {
  me.value = { role };
  const fetched = vi.fn(async (input: string) => Response.json(String(input) === "/v1/import-kinds" ? { kinds } : { imports: [] }));
  vi.stubGlobal("fetch", fetched);
  wrap(<ImportsScreen />);
  return fetched;
}

beforeAll(() => i18n.changeLanguage("en"));
afterAll(() => i18n.changeLanguage("fr-CM"));
beforeEach(() => sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStore.logout(identity);
});

describe("ImportsScreen", () => {
  it("offers the file of the one kind there is", async () => {
    show([{ code: "VEHICLES", moduleOn: true }]);
    expect(await screen.findByRole("heading", { name: "Vehicles" })).toBeTruthy();
    expect(screen.getByText("Nothing is saved until you confirm.")).toBeTruthy();
  });

  it("says why a kind cannot be imported when its module is off", async () => {
    show([{ code: "VEHICLES", moduleOn: false }]);
    expect(await screen.findByText("Vehicles: this module is not switched on for your company. Ask ROUTIQ for it.")).toBeTruthy();
    expect(screen.queryByText("Nothing is saved until you confirm.")).toBeNull();
  });

  it("asks what the file holds when there are several kinds, and says why Stock is missing", async () => {
    const user = userEvent.setup();
    show([{ code: "VEHICLES", moduleOn: true }, { code: "SUPPLIERS", moduleOn: true }, { code: "STOCK", moduleOn: false }]);
    expect(await screen.findByText("Items and opening stock: this module is not switched on for your company. Ask ROUTIQ for it.")).toBeTruthy();
    expect(screen.queryByText("Nothing is saved until you confirm.")).toBeNull();
    await openSelect(user, screen.getByLabelText("What does your file hold?"));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Vehicles", "Suppliers"]);
    await user.click(screen.getByRole("option", { name: "Suppliers" }));
    expect(await screen.findByText("Nothing is saved until you confirm.")).toBeTruthy();
  });

  it("refuses a role that may not import, without a read", () => {
    const fetched = show([{ code: "VEHICLES", moduleOn: true }], "FINANCE");
    expect(screen.getByText("Your role does not allow this action.")).toBeTruthy();
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe("ChooseFile", () => {
  const file = () => new File(["Immat\nLT 1"], "flotte.csv", { type: "text/csv" });
  type Upload = NonNullable<Parameters<typeof ChooseFile>[0]["uploadImpl"]>;

  function choose(uploadImpl: Upload, submit: ReturnType<typeof vi.fn>) {
    const onRead = vi.fn();
    wrap(<ChooseFile kind="VEHICLES" client={{ submit } as unknown as CommandClient} onRead={onRead} uploadImpl={uploadImpl} />);
    return onRead;
  }

  it("tries again with the same ids after the connection was lost, so the file is one import", async () => {
    const upload = vi.fn<Upload>().mockResolvedValueOnce({ ok: false, code: "NETWORK_ERROR" }).mockResolvedValue({ ok: true } as Awaited<ReturnType<Upload>>);
    const submit = vi.fn().mockResolvedValue({ ok: true, status: "COMMITTED" });
    const onRead = choose(upload, submit);
    await userEvent.upload(screen.getByLabelText("Choose your file, or drop it here"), file());
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("imports.retry") }));
    await vi.waitFor(() => expect(onRead).toHaveBeenCalledOnce());
    expect(upload.mock.calls[1]![0]).toBe(upload.mock.calls[0]![0]);
    expect(upload.mock.calls[0]![5]).toBe("IMPORT");
    expect(submit.mock.calls[0]![0].payload).toEqual({ importId: onRead.mock.calls[0]![0], artifactId: upload.mock.calls[0]![0], kind: "VEHICLES" });
  });

  it("leads to the import a file already belongs to", async () => {
    const submit = vi.fn().mockResolvedValue({ ok: false, status: "REJECTED", code: "IMPORT_FILE_ALREADY_USED", metadata: { importId: "earlier" } });
    const onRead = choose(vi.fn<Upload>().mockResolvedValue({ ok: true } as Awaited<ReturnType<Upload>>), submit);
    await userEvent.upload(screen.getByLabelText("Choose your file, or drop it here"), file());
    expect((await screen.findByRole("link", { name: "Open that import" })).getAttribute("href")).toBe("/more/import/earlier");
    expect(screen.queryByRole("button", { name: i18n.t("imports.retry") })).toBeNull();
    expect(onRead).not.toHaveBeenCalled();
  });
});
