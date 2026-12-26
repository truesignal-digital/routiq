import { lazyPaper } from "@/print/lazy-paper.js";

export const transferOrderPapers = lazyPaper(() => import("./transfer-order-paper.js"));
export const issuePapers = lazyPaper(() => import("./issue-paper.js"));
export const countSheetPapers = lazyPaper(() => import("./count-sheet-paper.js"));
export const receiptPapers = lazyPaper(() => import("./receipt-paper.js"));
