import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

/**
 * "I have seen this notice" (#756). The reader is the session's; the payload
 * names only a notice of theirs. `andOlder` also marks everything older, for
 * "mark all as read": it names the newest notice on the screen, so one that
 * arrives in the meantime stays unread.
 */
export const markNotificationsReadPayload = z.strictObject({
  notificationId: z.uuid(),
  andOlder: z.boolean(),
});

export const markNotificationsReadCommand = z.strictObject({
  name: z.literal("mark-notifications-read"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: markNotificationsReadPayload,
});

export type MarkNotificationsReadPayload = z.infer<typeof markNotificationsReadPayload>;
export type MarkNotificationsReadCommand = z.infer<typeof markNotificationsReadCommand>;
