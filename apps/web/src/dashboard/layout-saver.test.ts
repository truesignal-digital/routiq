import { describe, expect, it, vi } from "vitest";
import type { CommandSubmission, DashboardLayoutResponse } from "@routiq/contracts";
import type { CommandClient, SubmitResult } from "../commands/client.js";
import type { DashboardLayout } from "./layout-cards.js";
import { LayoutSaver } from "./layout-saver.js";

const STORED: DashboardLayout = [{ card: "result", side: "LEFT" }, { card: "todo", side: "RIGHT" }];
const MOVED: DashboardLayout = [{ card: "todo", side: "RIGHT" }, { card: "result", side: "LEFT" }];
const FEWER: DashboardLayout = [{ card: "todo", side: "RIGHT" }];
const change = { kind: "moved", name: "To do" } as const;

/** A server that holds one layout, refuses an old version, and can be cut off. */
function account(cards: DashboardLayout | null = STORED, version = 3) {
  const server = { cards, version, offline: false, loseAnswer: false, code: undefined as string | undefined };
  const sent: { cards: unknown; expectedVersion: unknown }[] = [];
  const done = (rowVersion: number) => ({ ok: true, outcome: { rowVersion } }) as unknown as SubmitResult;
  const client: CommandClient = {
    submit: async <P,>(submission: CommandSubmission<P>): Promise<SubmitResult> => {
      const payload = submission.payload as { cards: DashboardLayout | null };
      sent.push({ cards: payload.cards, expectedVersion: submission.envelope.expectedVersion });
      if (server.offline) return { ok: false, code: "NETWORK_ERROR" };
      if (server.code !== undefined) return { ok: false, code: server.code };
      if (submission.envelope.expectedVersion !== server.version) return { ok: false, code: "VERSION_CONFLICT" };
      server.cards = payload.cards;
      server.version += 1;
      if (server.loseAnswer) return { ok: false, code: "NETWORK_ERROR" };
      return done(server.version);
    },
  };
  const onSaved = vi.fn();
  const onFailed = vi.fn();
  const reread = vi.fn(async () => {
    if (server.offline) throw new Error("offline");
    return { cards: server.cards, version: server.version } as DashboardLayoutResponse;
  });
  const saver = new LayoutSaver({ client, reread, onSaved, onFailed });
  return { server, saver, sent, onSaved, onFailed, stored: { cards, version } };
}
const settled = (saver: LayoutSaver) => vi.waitFor(() => expect(saver.current()?.status).not.toBe("saving"));

describe("saving a Dashboard's layout", () => {
  it("saves on its own, and undo brings the one before back", async () => {
    const { server, saver, onSaved, stored } = account();
    saver.arrange(MOVED, change, stored);
    expect(saver.current()).toEqual({ cards: MOVED, status: "saving" });
    await settled(saver);
    expect(server.cards).toEqual(MOVED);
    expect(saver.current()).toBeUndefined();
    expect(onSaved.mock.calls[0]?.[0]).toEqual(change);
    (onSaved.mock.calls[0]?.[1] as () => void)();
    await settled(saver);
    expect(server.cards).toEqual(STORED);
  });

  it("sends the last of several quick changes, on the version of the one before", async () => {
    const { server, saver, sent, stored } = account();
    saver.arrange(MOVED, change, stored);
    saver.arrange(FEWER, { kind: "removed", name: "Result" }, stored);
    await settled(saver);
    expect(server.cards).toEqual(FEWER);
    expect(sent.map(({ expectedVersion }) => expectedVersion)).toEqual([3, 4]);
  });

  it("goes back to the standard Dashboard", async () => {
    const { server, saver, stored } = account();
    saver.arrange(null, { kind: "standard" }, stored);
    await settled(saver);
    expect(server.cards).toBeNull();
  });

  it("keeps an arrangement it could not send, says why, and sends it again when asked", async () => {
    const { server, saver, onSaved, onFailed, stored } = account();
    server.offline = true;
    saver.arrange(MOVED, change, stored);
    await settled(saver);
    expect(saver.current()).toEqual({ cards: MOVED, status: "failed", code: "NETWORK_ERROR" });
    expect(onFailed).toHaveBeenCalledWith("NETWORK_ERROR");
    expect(onSaved).not.toHaveBeenCalled();
    server.offline = false;
    saver.retry();
    await settled(saver);
    expect(server.cards).toEqual(MOVED);
    expect(saver.current()).toBeUndefined();
  });

  it("keeps one the server refused", async () => {
    const { server, saver, stored } = account();
    server.code = "INTERNAL_ERROR";
    saver.arrange(MOVED, change, stored);
    await settled(saver);
    expect(saver.current()).toMatchObject({ cards: MOVED, status: "failed", code: "INTERNAL_ERROR" });
  });

  it("asks which one to keep when another device changed it, and writes over nothing until then", async () => {
    const { server, saver, stored } = account();
    Object.assign(server, { cards: FEWER, version: 9 });
    saver.arrange(MOVED, change, stored);
    await settled(saver);
    expect(saver.current()).toEqual({ cards: MOVED, status: "conflict" });
    expect(server.cards).toEqual(FEWER);
    saver.keepMine();
    await settled(saver);
    expect(server.cards).toEqual(MOVED);
  });

  it("takes the other device's when told to", async () => {
    const { server, saver, stored } = account();
    Object.assign(server, { cards: FEWER, version: 9 });
    saver.arrange(MOVED, change, stored);
    await settled(saver);
    saver.takeOther();
    expect(saver.current()).toBeUndefined();
    expect(server.cards).toEqual(FEWER);
  });

  it("does not call its own lost answer another device's change", async () => {
    const { server, saver, stored } = account();
    server.loseAnswer = true;
    saver.arrange(MOVED, change, stored);
    await settled(saver);
    server.loseAnswer = false;
    saver.arrange(FEWER, change, stored);
    await settled(saver);
    expect(saver.current()).toBeUndefined();
    expect(server.cards).toEqual(FEWER);
  });
});
