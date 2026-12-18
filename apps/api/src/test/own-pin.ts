import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";

/**
 * A provisioned or added member must choose their own PIN before the API
 * answers anything else (`requireAuth`, PIN_CHANGE_REQUIRED). Tests that drive
 * such a member through the front door do what the app does first.
 */
export async function chooseOwnPin(
  app: FastifyInstance,
  token: string,
  currentPin: string,
  newPin = currentPin === "905173" ? "905174" : "905173",
): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/v1/commands/change-my-pin",
    headers: { authorization: `Bearer ${token}` },
    payload: {
      version: 1,
      envelope: { commandId: randomUUID(), idempotencyKey: `idem-${randomUUID()}`, origin: "HUMAN_UI" },
      payload: { currentPin, newPin },
    },
  });
  if (response.statusCode !== 200) throw new Error(`change-my-pin failed: ${response.statusCode} ${response.body}`);
  return newPin;
}
