import type { DriveScript } from "../browser.js";

/**
 * The approval-rules notice sits in the page's own column (#467). Needs a rule
 * change Finance has not acknowledged yet, made through the real command:
 * Run: pnpm verify up --reseed --slot N && pnpm verify api POST /v1/commands/update-approval-threshold --role director --json '{"version":1,"envelope":{"commandId":"<uuid>","idempotencyKey":"<unique>","origin":"HUMAN_UI"},"payload":{"commandType":"record-expense","amountMaxMinor":150000}}' --slot N && pnpm verify drive flow:rules-notice --role finance --lang en --slot N
 * Read-only itself (it never acknowledges the notice); add `--viewport 390x844` for the phone.
 */
const flow: DriveScript = async ({ page, shot, quiet, log, nav }) => {
  const misaligned: string[] = [];
  const notice = page.locator('[data-slot="approval-rules-notice"]');

  for (const [route, name] of [
    ["/", "home"],
    ["/my-settings", "my-settings"],
  ] as const) {
    await nav(route);
    await notice.waitFor({ timeout: 15_000 });
    await quiet();
    const title = page.getByRole("heading", { level: 1 }).first();
    await title.waitFor();
    const [noticeBox, titleBox] = [await notice.boundingBox(), await title.boundingBox()];
    const offset = Math.round((noticeBox?.x ?? 0) - (titleBox?.x ?? 0));
    log(`${route}: notice left ${noticeBox?.x}, title left ${titleBox?.x}, offset ${offset}px`);
    if (Math.abs(offset) > 1) misaligned.push(`${route} offset ${offset}px`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(`notice-${name}`, {
      caption:
        offset === 0
          ? "The rules notice starts on the page title's left edge"
          : `The rules notice starts ${Math.abs(offset)} px away from the page title`,
      highlight: notice,
    });
  }

  if (misaligned.length > 0) throw new Error(`notice not in the page column: ${misaligned.join("; ")}`);
};

export default flow;
