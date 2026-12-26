import { lazyPaper } from "@/print/lazy-paper.js";

export const tripPapers = lazyPaper(() => import("./trip-paper.js"));
