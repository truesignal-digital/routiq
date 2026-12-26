import type { AnyRouter } from "@tanstack/react-router";
import { workspaceSlug } from "@routiq/contracts";
import type { Identity } from "./session.js";

const HERE = "http://app.invalid";
const VEHICLE_PAGE = /^\/assets\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function parse(address: string | undefined): URL | undefined {
  if (address?.startsWith("/") !== true || !URL.canParse(address, HERE)) return undefined;
  const url = new URL(address, HERE);
  // "//elsewhere" and "/\elsewhere" start with a slash and still name another site.
  return url.origin === HERE ? url : undefined;
}

/**
 * An address that came in through the URL (`?redirect=`), kept only when it is
 * a page behind sign-in. The route tree is the list of those, so a new page
 * needs no entry here.
 */
export function appPage(router: Pick<AnyRouter, "getMatchedRoutes">, address: string | undefined): string | undefined {
  const url = parse(address);
  if (url === undefined) return undefined;
  const { foundRoute, matchedRoutes } = router.getMatchedRoutes(url.pathname);
  const behindSignIn = foundRoute !== undefined && matchedRoutes.some((route) => route.id === "/app");
  return behindSignIn ? url.pathname + url.search + url.hash : undefined;
}

/**
 * What a vehicle's printed code holds: its page and its company (#768). The
 * company only fills in the sign-in form and words a not-found; which vehicles
 * open is the server's answer, from the session.
 */
export function scannedVehicle(address: string | undefined): { page: string; company: string } | undefined {
  const url = parse(address);
  const company = workspaceSlug.safeParse(url?.searchParams.get("company"));
  if (url === undefined || !VEHICLE_PAGE.test(url.pathname) || !company.success) return undefined;
  return { page: `${url.pathname}?company=${company.data}`, company: company.data };
}

/**
 * A kept page was the last member's, so anyone else starts on Home. A scanned
 * vehicle is what this member just asked for, whoever used the phone before.
 */
export function pageAfterSignIn(kept: string | undefined, last: Identity | undefined, member: Identity): string {
  const sameMember = last?.workspaceSlug === member.workspaceSlug && last.username === member.username;
  if (last === undefined || sameMember) return kept ?? "/";
  return scannedVehicle(kept)?.page ?? "/";
}
