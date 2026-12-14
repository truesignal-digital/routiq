import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * `review:approve` holds only for the head it was given to (AGENTS.md, merge
 * rule). GitHub cannot check that: it does not know the report, the models or
 * the SHA. This check does, from the PR body's "Independent review" section:
 *
 *   - Author model: Claude Opus 5.5
 *   - Reviewer model: Claude Fable 5.2
 *   - Reviewed head SHA: 52681c4e
 *   - Report URL: https://...
 *
 * With `review:approve` on the PR it fails unless the reviewed SHA is the
 * current head, the two models differ and the report is linked; it also fails
 * when both review labels are on. Without `review:approve` there is nothing to
 * bind and it passes. Self-contained so CI runs the base branch's copy: a PR
 * cannot relax the check that judges it.
 */

function withoutComments(body: string): string {
  return body.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?-->/g, "");
}

/**
 * The value after `- Title:` (bullets and bold optional), or undefined when
 * absent or blank. Several fields may share a line, split by "·" or "|":
 * `- Author model: Opus 5.5 · Reviewer model: Fable 5.2`.
 */
export function field(body: string, title: string): string | undefined {
  const match = new RegExp(`(?:^|[·|])[ \\t]*(?:[-*][ \\t]+)?\\**${title}\\**:\\**[ \\t]*([^·|\\n]*)`, "im").exec(withoutComments(body));
  const value = match?.[1]?.replace(/[`*]/g, "").trim();
  return value === undefined || value === "" ? undefined : value;
}

const normalizeModel = (model: string) => model.toLowerCase().replace(/^claude\s+/, "").replace(/\s+/g, " ").trim();

export interface ReviewInput {
  body: string;
  labels: readonly string[];
  headSha: string;
}

export function bindingProblems({ body, labels, headSha }: ReviewInput): string[] {
  const approved = labels.includes("review:approve");
  const problems: string[] = [];
  if (approved && labels.includes("review:changes")) {
    problems.push("Both review:approve and review:changes are on. Remove the stale one.");
  }
  if (!approved) return problems;

  const sha = field(body, "Reviewed head SHA")?.toLowerCase();
  if (sha === undefined) {
    problems.push("review:approve is on, but the body names no `Reviewed head SHA:`.");
  } else if (!/^[0-9a-f]{7,40}$/.test(sha)) {
    problems.push(`Reviewed head SHA "${sha}" is not a commit SHA (7 to 40 hex characters).`);
  } else if (!headSha.toLowerCase().startsWith(sha)) {
    problems.push(
      `review:approve was given to ${sha}, but the head is now ${headSha.slice(0, 12)}. New commits invalidate approval: remove review:approve and review the current head.`,
    );
  }

  const author = field(body, "Author model");
  const reviewer = field(body, "Reviewer model");
  if (author === undefined || reviewer === undefined) {
    problems.push("review:approve needs both `Author model:` and `Reviewer model:` filled in.");
  } else if (normalizeModel(author) === normalizeModel(reviewer)) {
    problems.push(`The reviewer model must differ from the author model; both are "${author}".`);
  }

  const report = field(body, "Report URL") ?? field(body, "Report");
  if (report === undefined || !/^https:\/\/\S+/.test(report)) {
    problems.push("review:approve needs a `Report URL:` linking the review report (https).");
  }
  return problems;
}

/** True when node runs this file directly (resolving symlinks such as macOS /tmp), not when a test imports it. */
function isMain(): boolean {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1] ?? "")).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  const labels = JSON.parse(process.env.PR_LABELS ?? "[]") as { name: string }[];
  const problems = bindingProblems({
    body: process.env.PR_BODY ?? "",
    labels: labels.map((label) => label.name),
    headSha: process.env.HEAD_SHA ?? "",
  });
  if (problems.length > 0) {
    console.error(`Review binding fails:\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
  console.log(labels.some((label) => label.name === "review:approve") ? "Approval is bound to the current head." : "No review:approve label; nothing to bind.");
}
