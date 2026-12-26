import { categoriesQueryOptions } from "@/categories/useCategories.js";
import { localizedLabel } from "@/lib/format.js";
import type { Paper, PaperContext, PaperSource } from "@/print/paper.js";

/** The form with the company's own kinds of problem to tick, "Other" once nothing before it fits. */
export async function blankProblemReport(context: PaperContext, { queryClient, workspaceSlug }: PaperSource): Promise<Paper> {
  const kinds = (await queryClient.fetchQuery(categoriesQueryOptions(workspaceSlug, "ISSUE_TYPE"))) ?? [];
  const other = (kind: { code: string }) => kind.code === "OTHER";
  return problemReportPaper(
    [...kinds.filter((kind) => !other(kind)), ...kinds.filter(other)].map((kind) => localizedLabel(kind, context.locale)),
    context,
  );
}

/** Filled in by hand by a driver without the app, then typed in at the depot. */
export function problemReportPaper(kinds: readonly string[], { t, currentBranch }: PaperContext): Paper {
  return {
    title: t("titles.problemReport"),
    number: null,
    date: null,
    branch: currentBranch?.name ?? null,
    responsible: null,
    blocks: [
      {
        kind: "facts",
        facts: [
          { label: t("maintenance.fields.asset") },
          { label: t("problem.odometer") },
          { label: t("problem.place"), wide: true },
        ],
      },
      { kind: "text", title: t("maintenance.report.what"), lines: 7 },
      {
        kind: "facts",
        title: t("maintenance.report.canDrive"),
        facts: [{ label: "", choices: [t("maintenance.report.yes"), t("maintenance.report.no")], wide: true }],
      },
      ...(kinds.length === 0
        ? []
        : [{ kind: "facts" as const, title: t("maintenance.report.category"), facts: [{ label: "", choices: kinds, wide: true }] }]),
      { kind: "text", title: t("trip.remarks"), lines: 3 },
    ],
    signatures: [{ label: t("signatures.reportedBy") }, null, { label: t("signatures.receivedBy") }],
  };
}
