import { lazyPaper } from "@/print/lazy-paper.js";

export const entryPapers = lazyPaper(() => import("./entry-paper.js"));
export const paymentPapers = lazyPaper(() => import("./payments/payment-paper.js"));
