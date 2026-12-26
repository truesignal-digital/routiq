import type { Paper, PaperContext } from "@/print/paper.js";

/** Filled in by hand by a driver without the app, then typed in at the depot. */
export function problemReportPaper(kinds: readonly string[], { t, currentBranch }: PaperContext): Paper {
  return {
    title: t("titles.problemReport"),
    number: null,
    date: { label: t("date"), value: null },
    branch: currentBranch?.name ?? null,
    blocks: [
      {
        kind: "facts",
        facts: [
          { label: t("maintenance.fields.asset") },
          { label: t("trip.driver") },
          { label: t("problem.odometer") },
          { label: t("problem.place") },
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
