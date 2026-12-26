// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { PrintButton } from "./PrintButton.js";

const { printPaper, notifyPrintFailed } = vi.hoisted(() => ({ printPaper: vi.fn(), notifyPrintFailed: vi.fn() }));
vi.mock("./print-paper.js", () => ({ printPaper }));
vi.mock("../lib/notify.js", () => ({ notifyPrintFailed }));
vi.mock("../auth/me.js", () => ({ useMeContext: () => ({}) }));
vi.mock("../auth/store.js", () => ({ useActiveSession: () => undefined }));
vi.mock("../shell/branch-context.js", () => ({ useCurrentBranch: () => ({ currentBranch: undefined, options: [] }) }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));

const build = () => Promise.reject(new Error("not reached"));
const buttons = () => screen.getAllByRole("button");

beforeEach(() => vi.clearAllMocks());

it("prints once however often it is pressed, and shows that it is working", async () => {
  let ready = () => {};
  printPaper.mockReturnValueOnce(new Promise<void>((resolve) => (ready = resolve)));
  render(
    <>
      <PrintButton build={build} />
      <PrintButton build={build} label="other" />
    </>,
  );
  fireEvent.click(buttons()[0]!);
  await waitFor(() => expect(printPaper).toHaveBeenCalledOnce());
  expect(buttons()[0]).toHaveProperty("disabled", true);
  fireEvent.click(buttons()[0]!);
  fireEvent.click(buttons()[1]!);
  ready();
  await waitFor(() => expect(buttons()[0]).toHaveProperty("disabled", false));
  expect(printPaper).toHaveBeenCalledOnce();
});

it("can be pressed again after a print that failed", async () => {
  printPaper.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined);
  render(<PrintButton build={build} />);
  fireEvent.click(buttons()[0]!);
  await waitFor(() => expect(notifyPrintFailed).toHaveBeenCalledOnce());
  await waitFor(() => expect(buttons()[0]).toHaveProperty("disabled", false));
  fireEvent.click(buttons()[0]!);
  await waitFor(() => expect(printPaper).toHaveBeenCalledTimes(2));
});
