// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { fireEvent } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import en from "../i18n/locales/print.en.json";
import { companyLogoQueryOptions } from "../components/brand/company-logo.js";
import { LOGO } from "../test/company.js";
import { DOUALA, paperReader } from "../test/paper.js";
import type { Paper } from "./paper.js";
import { paperWords, printPaper } from "./print-paper.js";

const paper: Paper = {
  title: "Bon de commande",
  number: "BC-0042",
  date: null,
  branch: "Douala",
  responsible: "Hervé Nkoulou",
  notice: { title: "Pas encore approuvé" },
  blocks: [
    { kind: "facts", facts: [{ label: "Fournisseur", value: "Garage Akwa" }, { label: "Livraison" }] },
    {
      kind: "table",
      columns: [{ label: "Article", units: 9 }, { label: "Montant", units: 3, numeric: true }],
      rows: [["Filtre", { text: "5 000 FCFA", struck: true, under: "Rejeté" }]],
      totals: [{ label: "Total", value: "0 FCFA", strong: true }],
    },
  ],
  signatures: [{ label: "Demandé par", name: "Hervé" }, null, { label: "Fournisseur" }],
};

/** The sheet as it was when the browser was asked to print it. */
let printed: HTMLElement | undefined;
const print = vi.fn(() => {
  printed = document.getElementById("print-root")?.cloneNode(true) as HTMLElement | undefined;
});
const decode = vi.fn(() => Promise.resolve());

const run = (over: Partial<Parameters<typeof printPaper>[0]> = {}) =>
  printPaper({
    build: () => paper,
    me: paperReader(),
    workspaceSlug: "ngwa",
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    currentBranch: null,
    branches: [DOUALA],
    ...over,
  });

function withLogo(source: string) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(companyLogoQueryOptions("ngwa", LOGO.artifactId).queryKey, source);
  return { queryClient, me: paperReader({ companyLogo: LOGO }) };
}

beforeEach(async () => {
  printed = undefined;
  document.title = "ROUTIQ";
  vi.stubGlobal("print", print);
  HTMLImageElement.prototype.decode = decode;
  await i18n.changeLanguage("fr");
});
afterEach(() => {
  fireEvent.pointerDown(document.body);
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
afterAll(() => i18n.changeLanguage("fr-CM"));

describe("printPaper", () => {
  it("prints the company, the document, who printed it, and its page", async () => {
    await run();
    expect(print).toHaveBeenCalledOnce();
    const words = printed?.textContent ?? "";
    for (const said of ["Transports Ngwa", "Douala", "Bon de commande", "BC-0042", "Pas encore approuvé", "Imprimé depuis ROUTIQ par Awa Ndiaye", "Page 1 sur 1"]) {
      expect(words).toContain(said);
    }
    expect(printed?.querySelectorAll(".paper-signature")).toHaveLength(3);
    expect(printed?.querySelector(".paper-struck")?.textContent).toBe("5 000 FCFA");
  });

  it("leaves a line, not a word, where nobody recorded a value", async () => {
    await run();
    const values = [...(printed?.querySelectorAll(".paper-fact-value") ?? [])];
    expect(values.map((value) => value.textContent)).toEqual(["Garage Akwa", ""]);
    expect(values[1]?.querySelector(".paper-line")).not.toBeNull();
  });

  it("says the date, the branch and who is responsible under the same words on every document", async () => {
    await run();
    const strip = [...(printed?.querySelectorAll(".paper-strip-cell") ?? [])];
    expect(strip.map((cell) => cell.textContent)).toEqual(["Date", "AgenceDouala", "ResponsableHervé Nkoulou"]);
    expect(strip[0]?.querySelector(".paper-line")).not.toBeNull();
  });

  it("leaves out the number line of a document that has no number", async () => {
    await run({ build: () => ({ ...paper, number: undefined }) });
    expect(printed?.querySelector(".paper-name")?.textContent).not.toContain("N°");
    await run({ build: () => ({ ...paper, number: null }) });
    expect(printed?.querySelector(".paper-name")?.textContent).toContain("N°");
  });

  it("names the file after the document, and puts all of it away on the next touch", async () => {
    await run();
    expect(document.title).toBe("Bon de commande BC-0042");
    expect(document.getElementById("print-root")).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(document.getElementById("print-root")).toBeNull();
    expect(document.title).toBe("ROUTIQ");
  });

  it("waits for the logo before it prints", async () => {
    let ready = () => {};
    decode.mockReturnValueOnce(new Promise<void>((resolve) => (ready = resolve)));
    const printing = run(withLogo("blob:logo"));
    await vi.waitFor(() => expect(decode).toHaveBeenCalled());
    expect(print).not.toHaveBeenCalled();
    ready();
    await printing;
    expect(printed?.querySelector("img")?.getAttribute("src")).toBe("blob:logo");
  });

  it("prints with the company's name alone when the logo cannot be read", async () => {
    decode.mockRejectedValueOnce(new Error("broken picture"));
    await run(withLogo("blob:broken"));
    expect(printed?.querySelector("img")).toBeNull();
    expect(printed?.textContent).toContain("Transports Ngwa");
  });

  it("stops waiting for a logo that never comes", async () => {
    vi.useFakeTimers();
    decode.mockReturnValueOnce(Promise.resolve());
    const queryClient = new QueryClient();
    vi.spyOn(queryClient, "fetchQuery").mockReturnValue(new Promise(() => {}));
    const printing = run({ queryClient, me: paperReader({ companyLogo: LOGO }) });
    await vi.advanceTimersByTimeAsync(8_000);
    await printing;
    expect(print).toHaveBeenCalledOnce();
    expect(printed?.querySelector("img")).toBeNull();
  });

  it("leaves nothing behind when the document cannot be read", async () => {
    await expect(run({ build: () => Promise.reject(new Error("offline")) })).rejects.toThrow("offline");
    expect(print).not.toHaveBeenCalled();
    expect(document.getElementById("print-root")).toBeNull();
    expect(document.title).toBe("ROUTIQ");
  });
});

describe("paperWords", () => {
  it("reads the print catalogue first and the app's own words after it", () => {
    const t = paperWords("en");
    expect(t("titles.purchaseOrder")).toBe(en.titles.purchaseOrder);
    expect(t("common.print")).toBe("Print");
  });
});
