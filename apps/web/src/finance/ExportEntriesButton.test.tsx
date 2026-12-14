import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { ExportEntriesButton } from "./ExportEntriesButton.js";

const mocks = vi.hoisted(() => ({
  download: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("./exportEntries.js", () => ({ downloadEntriesExport: mocks.download }));
vi.mock("@/lib/notify.js", () => ({ notifyCommandSuccess: mocks.success, notifyCommandError: mocks.error }));

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  vi.clearAllMocks();
  cleanup();
  await i18n.changeLanguage("fr-CM");
});

describe("ExportEntriesButton", () => {
  it("says the file was downloaded, by name (#775)", async () => {
    mocks.download.mockResolvedValue({ ok: true, fileName: "ngwa-ecritures-2026-09.xlsx" });
    render(<ExportEntriesButton params={{ periodCode: "2026-09" }} />);

    await userEvent.setup().click(screen.getByRole("button", { name: "Export to Excel" }));

    await waitFor(() =>
      expect(mocks.success).toHaveBeenCalledWith("finance", "exported", [], {
        values: { fileName: "ngwa-ecritures-2026-09.xlsx" },
      }),
    );
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it("names the server's refusal instead", async () => {
    mocks.download.mockResolvedValue({ ok: false, code: "EXPORT_TOO_LARGE" });
    render(<ExportEntriesButton params={{}} />);

    await userEvent.setup().click(screen.getByRole("button", { name: "Export to Excel" }));

    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith("finance", "EXPORT_TOO_LARGE"));
    expect(mocks.success).not.toHaveBeenCalled();
  });
});
