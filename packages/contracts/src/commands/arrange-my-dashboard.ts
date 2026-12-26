import { z } from "zod";
import { placedCards } from "../dashboards.js";
import { commandEnvelope } from "../envelope.js";

/**
 * A person arranges their Dashboard (#883): the cards they keep, in order, or
 * null for the standard dashboard of their role. One arrangement per person,
 * so the payload has no id; the first is sent with `expectedVersion` 0 and
 * later ones with the version `GET /v1/dashboards/layout` returned.
 */
export const arrangeMyDashboardPayload = /* @__PURE__ */ (() => z.strictObject({ cards: placedCards.nullable() }))();

// Only the API and tests use the whole command; the pure mark lets the web build drop it.
export const arrangeMyDashboardCommand = /* @__PURE__ */ (() =>
  z.strictObject({
    name: z.literal("arrange-my-dashboard"),
    version: z.literal(1),
    envelope: commandEnvelope,
    payload: arrangeMyDashboardPayload,
  }))();

export type ArrangeMyDashboardPayload = z.infer<typeof arrangeMyDashboardPayload>;
export type ArrangeMyDashboardCommand = z.infer<typeof arrangeMyDashboardCommand>;
