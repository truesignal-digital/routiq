// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { i18n } from "../../i18n/index.js";
import { RoutiqLogo } from "./routiq-logo";

beforeAll(async () => {
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});
afterEach(cleanup);

describe("RoutiqLogo", () => {
  it("names the mark only when asked, for the collapsed rail", () => {
    render(<RoutiqLogo />);
    expect(screen.queryByRole("img")).toBeNull();
    cleanup();

    render(<RoutiqLogo markTitle="ROUTIQ logo" />);
    expect(screen.getByRole("img", { name: "ROUTIQ logo" })).toBeTruthy();
  });

  it("gives each mark on a page its own mask ids", () => {
    const { container } = render(
      <>
        <RoutiqLogo />
        <RoutiqLogo />
      </>,
    );
    const ids = [...container.querySelectorAll("mask")].map((mask) => mask.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
