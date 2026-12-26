import { describe, expect, it } from "vitest";
import { router } from "../router.js";
import { appPage, pageAfterSignIn, scannedVehicle } from "./after-sign-in.js";

const VEHICLE = "/assets/00000000-0000-4000-8000-00000000a001";

describe("an address kept for after sign-in", () => {
  it.each(["/", "/finance/entries?status=POSTED", `${VEHICLE}?company=transports-littoral`, `${VEHICLE}/money#top`])(
    "accepts the app's own page %s",
    (address) => expect(appPage(router, address)).toBe(address),
  );

  it.each([
    undefined,
    "",
    "https://example.com/assets",
    "//example.com/assets",
    "/\\example.com/assets",
    "javascript:alert(1)",
    "assets",
    "/no-such-page",
    "/login?redirect=/",
    "/choose-pin",
  ])("refuses %s", (address) => expect(appPage(router, address)).toBeUndefined());
});

describe("the vehicle a printed code names", () => {
  it("is read from exactly the printed shape", () => {
    expect(scannedVehicle(`${VEHICLE}?company=transports-littoral`)).toEqual({
      page: `${VEHICLE}?company=transports-littoral`,
      company: "transports-littoral",
    });
  });

  it("drops anything added to it", () => {
    expect(scannedVehicle(`${VEHICLE}?panel=entry.1&company=transports-littoral#x`)?.page).toBe(
      `${VEHICLE}?company=transports-littoral`,
    );
  });

  it.each([
    VEHICLE,
    `${VEHICLE}?company=`,
    `${VEHICLE}?company=Transports%20Littoral`,
    `${VEHICLE}?company=${"a".repeat(81)}`,
    `${VEHICLE}/money?company=transports-littoral`,
    "/assets/list?company=transports-littoral",
    "/finance?company=transports-littoral",
    undefined,
  ])("is not %s", (address) => expect(scannedVehicle(address)).toBeUndefined());
});

describe("where a member lands", () => {
  const amina = { username: "amina", workspaceSlug: "transports-littoral" };
  const herve = { username: "herve", workspaceSlug: "transports-littoral" };
  const kept = "/finance/entries";

  it.each([
    ["the kept page, for the person who left it", kept, amina, kept],
    ["the kept page, on a phone nobody has used", kept, undefined, kept],
    ["Home, when someone else left the page", kept, herve, "/"],
    ["Home, when nothing was kept", undefined, amina, "/"],
    ["the scanned vehicle, whoever used the phone last", `${VEHICLE}?company=transports-littoral`, herve, `${VEHICLE}?company=transports-littoral`],
  ])("%s", (_case, page, last, landing) => {
    expect(pageAfterSignIn(page, last, amina)).toBe(landing);
  });
});
