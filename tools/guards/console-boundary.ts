import { importsOf, resolveSpecifier } from "./module-boundaries.js";
import { isTestFile, type SourceFile, type Violation } from "./scan.js";

const CONSOLE = "apps/console/src/";
const CONSOLE_SERVER = "apps/api/src/console/";
const WEB = "apps/web/src/";

/** What both apps draw with. None of it knows a company, a session or a screen. */
export const SHARED_WITH_CONSOLE: readonly string[] = [
  "components/ui/",
  "components/brand/",
  "components/error-banner",
  "lib/utils",
  "lib/theme",
  "i18n/language",
  "i18n/zod-error-map",
];

const shared = (inner: string) =>
  SHARED_WITH_CONSOLE.some((allowed) => (allowed.endsWith("/") ? inner.startsWith(allowed) : inner === allowed));

function refused(file: SourceFile, specifier: string, typeOnly: boolean): boolean {
  if (file.path.startsWith(CONSOLE)) {
    if (specifier.startsWith("@routiq/web")) return true;
    const target = resolveSpecifier(file.path, specifier);
    return target !== undefined && target.startsWith(WEB) && !shared(target.slice(WEB.length));
  }
  if (file.path.startsWith(WEB)) {
    if (specifier.startsWith("@routiq/console") || specifier === "@routiq/contracts/console") return true;
    return resolveSpecifier(file.path, specifier)?.startsWith("apps/console/") ?? false;
  }
  if (file.path.startsWith(CONSOLE_SERVER)) {
    return !typeOnly && resolveSpecifier(file.path, specifier) === "apps/api/src/db/client";
  }
  return false;
}

/**
 * ADR-0020. Limit: a shared primitive that itself starts importing a company's
 * session is not visible here; B1 already keeps primitives free of modules.
 */
export function consoleBoundaryViolations(files: readonly SourceFile[]): Violation[] {
  return files
    .filter((file) => /\.tsx?$/.test(file.path) && !isTestFile(file.path))
    .flatMap((file) =>
      importsOf(file)
        .filter(({ specifier, text }) => refused(file, specifier, /^(import|export)\s+type\b/.test(text)))
        .map(({ line, text }) => ({ path: file.path, line, text })),
    );
}
