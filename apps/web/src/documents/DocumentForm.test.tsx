// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { sessionStore } from "../auth/store.js";
import type { CommandClient, SubmitResult } from "../commands/client.js";
import { i18n } from "../i18n/index.js";
import { openSelect } from "../test-select.js";
import { describeCommandForm } from "../test/form-harness.js";
import { DocumentForm } from "./DocumentForm.js";
import type { AssetDocument } from "./model.js";

const mocks = vi.hoisted(() => ({
  toastAdd: vi.fn(),
  useCategories: vi.fn(),
  useAssets: vi.fn(),
  documents: [] as AssetDocument[],
}));

vi.mock("@/components/ui/toast.js", () => ({ toast: { add: mocks.toastAdd } }));
vi.mock("../assets/useAssets.js", () => ({ useAssets: mocks.useAssets }));
vi.mock("../categories/useCategories.js", () => ({ useCategories: mocks.useCategories }));
vi.mock("./useDocuments.js", () => ({
  useAssetDocuments: (assetId: string | undefined) => ({
    data: assetId === undefined ? undefined : { documents: mocks.documents },
    isLoading: false,
  }),
}));

const ASSET_ID = "00000000-0000-4000-8000-000000000004";
const OLD_DOCUMENT_ID = "00000000-0000-4000-8000-000000000070";
const LISTED_ASSET = {
  id: ASSET_ID,
  assetCode: "DLA-T-001",
  registrationNumber: "LT 123 AB",
  manufacturer: "Mercedes",
  model: "Actros",
  branch: { code: "DLA", name: "Douala" },
};
const DOCUMENT_TYPES = [
  ["INSURANCE", "Assurance", "Insurance"],
  ["ROADWORTHINESS", "Visite technique", "Roadworthiness"],
  ["REGISTRATION", "Carte grise", "Registration"],
  ["TRANSPORT_LICENCE", "Licence de transport", "Transport licence"],
  ["OTHER", "Autre", "Other"],
].map(([code, labelFr, labelEn]) => ({ code, labelFr, labelEn }));
const sessionIdentity = { username: "amina", workspaceSlug: "sotrafret" };

const insurance: AssetDocument = {
  id: OLD_DOCUMENT_ID,
  type: { code: "INSURANCE", labelFr: "Assurance", labelEn: "Insurance" },
  title: "Chanas Assurances",
  documentNumber: "POL-2025-118",
  issuedAt: "2025-09-20",
  expiresAt: "2026-09-19",
  supersedesDocumentId: null,
  supersededByDocumentId: null,
  createdAt: "2025-09-20T08:00:00.000Z",
  artifactCount: 0,
  artifacts: [],
};

type Seen = { name: string; payload: Record<string, unknown> };

function recordingClient(result: SubmitResult): CommandClient & { seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    seen,
    submit: async (submission) => {
      seen.push(submission as Seen);
      return result;
    },
  };
}

const committed: SubmitResult = {
  ok: true,
  outcome: { commandId: "c1", recordId: "d1", rowVersion: 1, warnings: [], idempotentReplay: false },
};

function inPanel(node: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <Sheet open>
        <SheetContent>{node}</SheetContent>
      </Sheet>
    </QueryClientProvider>,
  );
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.documents = [];
  sessionStore.save({
    ...sessionIdentity,
    token: "token",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  mocks.useAssets.mockReturnValue({
    data: { pages: [{ items: [LISTED_ASSET], nextCursor: null }] },
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  });
  mocks.useCategories.mockReturnValue({ data: DOCUMENT_TYPES, isPending: false, isError: false });
});

afterEach(() => {
  sessionStore.logout(sessionIdentity);
  cleanup();
});

async function chooseType(user: UserEvent) {
  await openSelect(user, screen.getByLabelText("Document type"));
  await user.click(await screen.findByRole("option", { name: "Insurance" }));
}

describeCommandForm("DocumentForm with no vehicle given", {
  command: "add-or-renew-document",
  render: ({ client, onDismiss }) => <DocumentForm surface="dialog" client={client} onDismiss={onDismiss} />,
  opened: () => {
    // The vehicle is asked first; what is on the paper beyond its date is folded.
    const fields = [...document.querySelectorAll('[data-slot="kit-label"]')].map((label) => label.textContent);
    expect(fields.slice(0, 4)).toEqual(["Vehicle", "Document type", "Expires", "Photo or PDF"]);
  },
  fill: async (user) => {
    await user.click(screen.getByRole("combobox", { name: "Vehicle" }));
    await user.click(await screen.findByRole("option", { name: /^DLA-T-001/ }));
    await chooseType(user);
  },
  payload: { documentId: expect.any(String) as string, assetId: ASSET_ID, documentTypeCode: "INSURANCE" },
});

describe("DocumentForm on a vehicle's record panel", () => {
  // The harness above puts the language back to French when it is done.
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });

  it("renews: the vehicle and the document type are fixed, and the new one supersedes the old", async () => {
    const client = recordingClient(committed);
    const onDone = vi.fn();
    inPanel(
      <DocumentForm
        surface="panel"
        pinnedAssetId={ASSET_ID}
        pinnedAssetLabel="DLA-T-001 · Mercedes Actros"
        renews={insurance}
        back={{ label: "Insurance", onBack: vi.fn() }}
        client={client}
        onDone={onDone}
        onDismiss={vi.fn()}
      />,
    );

    const panel = screen.getByRole("dialog", { name: "Renew Chanas Assurances" });
    expect(within(panel).getByText("DLA-T-001 · Mercedes Actros")).toBeTruthy();
    expect(within(panel).getByLabelText("Document type").getAttribute("data-disabled")).not.toBeNull();
    // Pre-filled from the document being renewed.
    expect((within(panel).getByLabelText("Number") as HTMLInputElement).value).toBe("POL-2025-118");

    const expires = within(panel).getByLabelText("Expires");
    await userEvent.clear(expires);
    await userEvent.type(expires, "2027-09-19");
    await userEvent.click(within(panel).getByRole("button", { name: "Save renewal" }));

    await waitFor(() => expect(onDone).toHaveBeenCalledWith(true));
    expect(client.seen[0]!.name).toBe("add-or-renew-document");
    expect(client.seen[0]!.payload).toMatchObject({
      assetId: ASSET_ID,
      documentTypeCode: "INSURANCE",
      supersedesDocumentId: OLD_DOCUMENT_ID,
      expiresAt: "2027-09-19",
    });
    expect(mocks.toastAdd).toHaveBeenCalledWith({ type: "success", title: "Document renewed" });
  });

  it("answers an already-superseded renewal as information, keeping the form", async () => {
    const onDismiss = vi.fn();
    inPanel(
      <DocumentForm
        surface="panel"
        pinnedAssetId={ASSET_ID}
        pinnedAssetLabel="DLA-T-001"
        renews={insurance}
        client={recordingClient({ ok: false, code: "DOCUMENT_ALREADY_SUPERSEDED" })}
        onDismiss={onDismiss}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Save renewal" }));

    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("offers to replace the insurance already on file, and does it unless told not to", async () => {
    const user = userEvent.setup();
    const later: AssetDocument = { ...insurance, id: "00000000-0000-4000-8000-000000000071", expiresAt: "2028-01-01" };
    mocks.documents = [later, insurance];
    const client = recordingClient(committed);
    const onDone = vi.fn();
    inPanel(
      <DocumentForm
        surface="panel"
        pinnedAssetId={ASSET_ID}
        pinnedAssetLabel="DLA-T-001"
        client={client}
        onDone={onDone}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.queryByRole("checkbox")).toBeNull();
    await chooseType(user);
    const replaces = screen.getByRole("checkbox", {
      name: "This replaces the current one: Chanas Assurances, valid until 19 September 2026.",
    });
    expect(replaces.getAttribute("aria-checked")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Save document" }));

    await waitFor(() => expect(onDone).toHaveBeenCalledWith(true));
    expect(client.seen[0]!.payload).toMatchObject({ supersedesDocumentId: OLD_DOCUMENT_ID });
    expect(mocks.toastAdd).toHaveBeenCalledWith({ type: "success", title: "Document renewed" });
  });

  it("keeps both when the person says the new one replaces nothing", async () => {
    const user = userEvent.setup();
    mocks.documents = [insurance];
    const client = recordingClient(committed);
    const onDone = vi.fn();
    inPanel(
      <DocumentForm surface="panel" pinnedAssetId={ASSET_ID} client={client} onDone={onDone} onDismiss={vi.fn()} />,
    );
    await chooseType(user);
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Save document" }));

    await waitFor(() => expect(onDone).toHaveBeenCalledWith(false));
    expect(client.seen[0]!.payload).not.toHaveProperty("supersedesDocumentId");
    expect(mocks.toastAdd).toHaveBeenCalledWith({ type: "success", title: "Document saved" });
  });

  it.each([
    ["another type", { ...insurance, type: { code: "REGISTRATION", labelFr: "Carte grise", labelEn: "Registration" } }],
    ["already replaced", { ...insurance, supersededByDocumentId: "00000000-0000-4000-8000-000000000072" }],
    ["no expiry", { ...insurance, expiresAt: null }],
  ])("asks nothing when what is on file is %s", async (_, onFile) => {
    const user = userEvent.setup();
    mocks.documents = [onFile];
    inPanel(<DocumentForm surface="panel" pinnedAssetId={ASSET_ID} onDismiss={vi.fn()} />);
    await chooseType(user);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
