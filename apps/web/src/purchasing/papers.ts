import { lazyPaper } from "@/print/lazy-paper.js";

export const purchaseOrderPapers = lazyPaper(() => import("./purchase-order-paper.js"));
