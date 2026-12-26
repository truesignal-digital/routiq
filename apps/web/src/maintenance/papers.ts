import { lazyPaper } from "@/print/lazy-paper.js";

export const workOrderPapers = lazyPaper(() => import("./work-order-paper.js"));
export const problemReportPapers = lazyPaper(() => import("./problem-report-paper.js"));
