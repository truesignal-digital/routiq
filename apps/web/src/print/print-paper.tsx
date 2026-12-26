import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import type { QueryClient } from "@tanstack/react-query";
import type { MeContext } from "../auth/me.js";
import { companyLogoQueryOptions } from "../components/brand/company-logo.js";
import { i18n } from "../i18n/index.js";
import en from "../i18n/locales/print.en.json";
import fr from "../i18n/locales/print.fr.json";
import { formatDateTime } from "../lib/format.js";
import { paginate } from "./paginate.js";
import type { Paper, PaperContext } from "./paper.js";
import { drawPaper, PaperMeasure, PaperPages, type DrawnPaper, type PaperFrame } from "./PaperPages.js";
import styles from "./print.css?inline";

export const PRINT_NAMESPACE = "print";

/** The room the logo has, and the most a small picture is enlarged: past 96 dots an inch it blurs. */
const LOGO_ROOM_MM = { width: 45, height: 12 };
/** The black ground a white logo needs, on each side of it. */
const LOGO_GROUND_MM = 1.5;
const MM_PER_PIXEL = 25.4 / 96;
/** Long enough for a slow connection; after it the paper carries the company's name alone. */
const LOGO_WAIT_MS = 8000;

/** Kept clear above the signature boxes and the footer, so a page is never filled to the last hair. */
const CLEAR_MM = 4;

export interface PrintRequest {
  build: (context: PaperContext) => Paper | Promise<Paper>;
  me: MeContext;
  workspaceSlug: string | undefined;
  queryClient: QueryClient;
  currentBranch: PaperContext["currentBranch"];
  branches: readonly { id: string; code: string; name: string }[];
}

/** The print catalogue's words over the app's own, which already follow the company's vocabulary. */
export function paperWords(language: string) {
  // Silent: nothing on screen reads these words, so nothing there has to draw again.
  i18n.addResourceBundle("fr", PRINT_NAMESPACE, fr, true, false, { silent: true });
  i18n.addResourceBundle("en", PRINT_NAMESPACE, en, true, false, { silent: true });
  return i18n.getFixedT(language, [PRINT_NAMESPACE, "translation"]);
}

export function paperContext(request: Pick<PrintRequest, "me" | "currentBranch" | "branches">): PaperContext {
  const locale = i18n.resolvedLanguage ?? "fr";
  return {
    t: paperWords(locale),
    locale,
    me: request.me,
    currentBranch: request.currentBranch,
    branchName: ({ id, code }) =>
      request.branches.find((branch) => branch.id === id || branch.code === code)?.name ?? code ?? null,
  };
}

async function readLogo({ me, workspaceSlug, queryClient }: PrintRequest): Promise<PaperFrame["logo"]> {
  const logo = me.companyLogo;
  if (logo === undefined || logo === null) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const source = await Promise.race([
      queryClient.fetchQuery(companyLogoQueryOptions(workspaceSlug, logo.artifactId)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("LOGO_TOO_SLOW")), LOGO_WAIT_MS);
      }),
    ]);
    const picture = new Image();
    picture.src = source;
    // Decoded here, so the page is never printed with a hole where the logo goes.
    await picture.decode();
    const enlarged = { width: logo.width * MM_PER_PIXEL, height: logo.height * MM_PER_PIXEL };
    const darkGround = logo.ground === "DARK";
    const ground = darkGround ? 2 * LOGO_GROUND_MM : 0;
    const scale = Math.min(1, (LOGO_ROOM_MM.width - ground) / enlarged.width, (LOGO_ROOM_MM.height - ground) / enlarged.height);
    return {
      source,
      width: enlarged.width * scale,
      height: enlarged.height * scale,
      darkGround,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The pages a paper takes, from the heights the browser gives its strips. */
function measure(root: Root, host: HTMLElement, paper: Paper, frame: PaperFrame, drawn: DrawnPaper) {
  flushSync(() => root.render(<PaperMeasure paper={paper} frame={frame} drawn={drawn} />));
  const page = host.querySelector(".paper");
  if (page === null) throw new Error("PRINT_NOT_DRAWN");
  const top = page.getBoundingClientRect().top;
  const mm = page.getBoundingClientRect().width / 210;
  const heights = (name: string) =>
    [...(host.querySelector(`[data-measure="${name}"]`)?.children ?? [])].map((child) => child.getBoundingClientRect().height);
  const [first, rest] = [...host.querySelectorAll(".paper-head")].map((head) => head.getBoundingClientRect().bottom - top + 2 * mm);
  const above = (selector: string) => (host.querySelector(selector)?.getBoundingClientRect().top ?? top) - top;
  if (first === undefined || rest === undefined) throw new Error("PRINT_NOT_DRAWN");
  const foot = above(".paper-foot") - CLEAR_MM * mm;
  const signed = above(".paper-signatures") - CLEAR_MM * mm;
  const pieces = heights("pieces").map((height, index) => ({ ...drawn.pieces[index], height }));
  const slices = paginate(pieces, heights("headings"), {
    first: foot - first,
    rest: foot - rest,
    signatures: foot - signed,
  });
  return { slices, bodyTop: { first, rest } };
}

let putAway: (() => void) | undefined;

/**
 * Lays the document out beside the app and hands it to the browser's own
 * printing. Everything of it leaves the page again on the person's next touch
 * or key: Android draws its preview long after `print()` returns, and says
 * `afterprint` before it has.
 */
export async function printPaper(request: PrintRequest): Promise<void> {
  const context = paperContext(request);
  const { t, locale, me } = context;
  const [paper, logo] = await Promise.all([request.build(context), readLogo(request)]);
  const frame: PaperFrame = {
    company: me.workspaceName,
    logo,
    labels: {
      number: t("frame.number"),
      branch: t("frame.branch"),
      responsible: t("frame.responsible"),
      name: t("frame.name"),
      date: t("frame.date"),
      signature: t("frame.signature"),
    },
    printed: t("frame.printed", { name: me.displayName, date: formatDateTime(new Date(), locale) }),
    page: (page, pages) => t("frame.page", { page, pages }),
  };

  putAway?.();
  const style = document.createElement("style");
  style.textContent = styles;
  const host = document.createElement("div");
  host.id = "print-root";
  host.lang = locale;
  host.setAttribute("aria-hidden", "true");
  document.head.append(style);
  document.body.append(host);
  const root = createRoot(host);
  // The browser proposes the page's title as the file's name when saving as PDF.
  const appTitle = document.title;
  const paperTitle = [paper.title, paper.number].filter(Boolean).join(" ");
  document.title = paperTitle;

  const done = () => {
    putAway = undefined;
    window.removeEventListener("pointerdown", done, true);
    window.removeEventListener("keydown", done, true);
    if (document.title === paperTitle) document.title = appTitle;
    root.unmount();
    host.remove();
    style.remove();
  };
  putAway = done;

  try {
    const drawn = drawPaper(paper);
    const { slices, bodyTop } = measure(root, host, paper, frame, drawn);
    flushSync(() => root.render(<PaperPages paper={paper} frame={frame} drawn={drawn} slices={slices} bodyTop={bodyTop} />));
    window.print();
  } catch (error) {
    done();
    throw error;
  }
  window.addEventListener("pointerdown", done, true);
  window.addEventListener("keydown", done, true);
}

