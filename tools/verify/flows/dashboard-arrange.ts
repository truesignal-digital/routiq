import type { DriveScript } from "../browser.js";

/**
 * Home is arranged where it stands (#883), with no Edit button: a card moves
 * with the mouse, with the keyboard and, on a touch screen, by holding its
 * handle, while a swipe that starts on the handle only scrolls. Customize adds
 * a card, and "Back to the default" undoes it all. Each change is on the
 * account at once and still there after a reload. A month opens its details.
 * Writes, and leaves the default Dashboard.
 * Run: pnpm verify drive flow:dashboard-arrange --role director --lang fr --reel
 *      (and --viewport 390x844)
 */
const flow: DriveScript = async ({ page, t, nav, shot, quiet, log, apiGet }) => {
  const phone = (page.viewportSize()?.width ?? 1440) < 768;
  const save = async (act: () => Promise<unknown>) => {
    const answer = page.waitForResponse((response) => response.url().includes("arrange-my-dashboard"));
    await act();
    const status = (await answer).status();
    if (status !== 200) throw new Error(`arrange-my-dashboard → ${status}`);
    await quiet();
  };
  const arranged = async () => {
    const { cards } = (await apiGet("/v1/dashboards/layout")).body as { cards: { card: string; side: string }[] | null };
    return cards === null ? "default" : cards.map(({ card, side }) => `${card}:${side}`).join(" ");
  };
  const changed = async (how: string, before: string) => {
    const now = await arranged();
    if (now === before) throw new Error(`${how} did not change the layout: ${now}`);
    log(`${how}: ${now}`);
    return now;
  };
  const customize = page.getByRole("button", { name: t("Personnaliser", "Customize"), exact: true });
  // The message that says a change is saved is a dialog too.
  const dialog = page.getByRole("dialog").filter({ has: page.locator("[data-slot='card-picker'], [data-slot='trace-sum']") });
  const done = dialog.getByRole("button", { name: t("Terminé", "Done") });
  const standard = dialog.getByRole("button", { name: t("Revenir au tableau standard", "Back to the default") });
  const toDefault = async () => {
    await customize.click();
    await done.waitFor();
    if ((await standard.count()) > 0) await save(() => standard.click());
    await done.click();
    await dialog.waitFor({ state: "hidden" });
  };

  await nav("/?range=12-months");
  await quiet();
  await toDefault();
  await shot("default", { caption: "The default Dashboard for this role; every card has its handle, with nothing to press first" });
  let layout = await arranged();

  await customize.click();
  await save(() => dialog.getByRole("checkbox", { name: t("Pourquoi le résultat a changé", "Why the result changed") }).click());
  layout = await changed("Customize", layout);
  await shot("customize", { caption: "Customize: each card with its name, what it says and a small picture; a tick adds it", highlight: dialog });
  await done.click();
  await dialog.waitFor({ state: "hidden" });

  const grip = page.locator("#dashboard-grip-spending");
  await grip.scrollIntoViewIfNeeded();
  if (!phone) {
    const from = await grip.boundingBox();
    const to = await page.locator("[data-card='todo']").boundingBox();
    if (from === null || to === null) throw new Error("card not on screen");
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 60, from.y + 30, { steps: 6 });
    await page.mouse.move(to.x + to.width / 2, to.y + 10, { steps: 12 });
    await page.locator("[data-chosen]").waitFor();
    await shot("dragging", { caption: "A card held with the mouse: a line shows where it will land", windowOnly: true });
    await save(() => page.mouse.up());
    layout = await changed("mouse", layout);
  }

  await grip.focus();
  // dnd-kit measures between keys: give each step a moment, as a person would.
  await page.keyboard.press("Space");
  await page.waitForTimeout(300);
  await page.keyboard.press(phone ? "ArrowUp" : "ArrowDown");
  await page.waitForTimeout(400);
  await save(() => page.keyboard.press("Space"));
  layout = await changed("keyboard", layout);

  if (phone) {
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    const swipeUp = async (holdMs: number) => {
      // Low on the screen, so the card above is in reach whatever its height today.
      await grip.evaluate((element) => {
        element.scrollIntoView({ block: "end" });
        window.scrollBy(0, 90);
      });
      const box = await grip.boundingBox();
      if (box === null) throw new Error("handle not on screen");
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      const above = await grip.evaluate((element) => {
        const cards = [...document.querySelectorAll("[data-card]")];
        const own = cards.findIndex((card) => card.contains(element));
        return cards[own - 1]?.getBoundingClientRect().top ?? 0;
      });
      const step = (y - Math.max(above + 10, 110)) / 12;
      await touch("touchStart", x, y);
      await page.waitForTimeout(holdMs);
      for (let moved = 1; moved <= 12; moved += 1) {
        await touch("touchMove", x, y - moved * step);
        await page.waitForTimeout(16);
      }
      await page.waitForTimeout(300);
    };
    await swipeUp(0);
    if ((await page.locator("[data-slot='dashboard-held']").count()) > 0) throw new Error("a swipe picked the card up");
    await touch("touchEnd");
    await quiet();
    if ((await arranged()) !== layout) throw new Error("a swipe that started on the handle moved the card");
    log("a swipe on the handle scrolls and moves nothing");
    await swipeUp(400);
    await shot("holding", { caption: "Held for a moment, then moved: only this picks a card up on a phone", windowOnly: true });
    await save(() => touch("touchEnd"));
    layout = await changed("touch", layout);
  }

  const onScreen = async () =>
    (await page.locator("[data-card]").evaluateAll((cards) => cards.map((card) => card.getAttribute("data-card")))).join(" ");
  const placed = await onScreen();
  await page.reload();
  await page.locator("[data-card='months']").waitFor();
  await quiet();
  if ((await arranged()) !== layout) throw new Error("the saved layout changed on reload");
  if ((await onScreen()) !== placed) throw new Error(`reloaded as ${await onScreen()}, left as ${placed}`);
  log(`on screen after a reload: ${placed}`);
  await shot("after-reload", { caption: "Reloaded: the cards are where they were put" });

  await page.locator("[data-slot='money-months'] li button").last().click();
  await dialog.locator("[data-slot='trace-month-expenses'] li").first().waitFor();
  await quiet();
  await shot("month", { caption: "A month opens its details: revenue, expenses by category, and the result", highlight: dialog });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  await toDefault();
  if ((await arranged()) !== "default") throw new Error("Back to the default left a layout behind");
  await shot("back-to-default", { caption: "Back to the default" });
};

export default flow;
