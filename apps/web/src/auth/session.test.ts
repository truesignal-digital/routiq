import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionStore } from "./session.js";

function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: () => null,
    length: 0,
  };
}

const future = new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString();
const past = new Date(Date.now() - 1000).toISOString();

describe("SessionStore", () => {
  let storage: Storage;
  let store: SessionStore;

  beforeEach(() => {
    storage = fakeStorage();
    store = new SessionStore(storage);
  });

  it("keeps a session's choose-your-PIN request across a restart until the member chooses", () => {
    store.save({ username: "amina", workspaceSlug: "sotrafret", token: "t1", expiresAt: future, pinChangeRequired: true });
    expect(new SessionStore(storage).getActive()?.pinChangeRequired).toBe(true);
    store.pinChosen();
    expect(store.getActive()).toEqual({ username: "amina", workspaceSlug: "sotrafret", token: "t1", expiresAt: future });
    expect(new SessionStore(storage).getActive()?.pinChangeRequired).toBeUndefined();
  });

  it("saves a session keyed by username and makes it active", () => {
    store.save({ username: "amina", workspaceSlug: "sotrafret", token: "t1", expiresAt: future });
    expect(store.getActive()?.username).toBe("amina");
    expect(store.getActive()?.token).toBe("t1");
  });

  it("holds one session: the next person's sign-in replaces the first and returns its token to end", () => {
    expect(store.save({ username: "amina", workspaceSlug: "sotrafret", token: "t1", expiresAt: future })).toEqual([]);
    expect(store.save({ username: "bakary", workspaceSlug: "sotrafret", token: "t2", expiresAt: future })).toEqual(["t1"]);
    expect(store.getActive()?.username).toBe("bakary");
    expect(store.getSession({ username: "amina", workspaceSlug: "sotrafret" })).toBeUndefined();
    expect(storage.getItem("routiq.sessions.v1")).not.toContain("t1");
  });

  it("replaces a session another tab opened since, and has nothing to end when the earlier one expired", () => {
    const otherTab = new SessionStore(storage);
    otherTab.save({ username: "amina", workspaceSlug: "sotrafret", token: "t1", expiresAt: future });
    expect(store.save({ username: "bakary", workspaceSlug: "sotrafret", token: "t2", expiresAt: past })).toEqual(["t1"]);
    expect(store.save({ username: "amina", workspaceSlug: "sotrafret", token: "t3", expiresAt: future })).toEqual([]);
  });

  it("signing out in a tab left open does not sign out the person who signed in since", () => {
    store.save({ username: "amina", workspaceSlug: "sotrafret", token: "t1", expiresAt: future });
    new SessionStore(storage).save({ username: "bakary", workspaceSlug: "sotrafret", token: "t2", expiresAt: future });
    store.logout({ username: "amina", workspaceSlug: "sotrafret" });
    expect(new SessionStore(storage).getActive()?.token).toBe("t2");
  });

  it("logout keeps the last identity for prefill — PIN required, username remembered", () => {
    store.save({ username: "amina", workspaceSlug: "sotrafret", token: "t1", expiresAt: future });
    store.logout({ username: "amina", workspaceSlug: "sotrafret" });
    expect(store.getActive()).toBeUndefined();
    expect(store.getLastIdentity()).toEqual({ username: "amina", workspaceSlug: "sotrafret" });
  });

  it("an expired session is not returned as active but its username is remembered for re-prompt", () => {
    store.save({ username: "amina", workspaceSlug: "sotrafret", token: "t1", expiresAt: past });
    expect(store.getActive()).toBeUndefined();
    expect(store.getLastIdentity()).toEqual({ username: "amina", workspaceSlug: "sotrafret" });
  });

  it("survives a restart — a new store over the same storage sees the session", () => {
    store.save({ username: "amina", workspaceSlug: "sotrafret", token: "t1", expiresAt: future });
    const rebooted = new SessionStore(storage);
    expect(rebooted.getActive()?.token).toBe("t1");
  });

  it("notifies subscribers on save and logout", () => {
    const listener = vi.fn();
    store.subscribe(listener);
    store.save({ username: "amina", workspaceSlug: "sotrafret", token: "t1", expiresAt: future });
    store.logout({ username: "amina", workspaceSlug: "sotrafret" });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("getToken returns the active session token for the command client", () => {
    expect(store.getToken()).toBeUndefined();
    store.save({ username: "amina", workspaceSlug: "sotrafret", token: "t1", expiresAt: future });
    expect(store.getToken()).toBe("t1");
  });

  it("remembers who signed in here, the latest first, through sign-out and a restart", () => {
    store.save({ username: "amina", workspaceSlug: "sotrafret", token: "t1", expiresAt: future });
    store.save({ username: "admin", workspaceSlug: "voyage-plus", token: "t2", expiresAt: future });
    store.save({ username: "admin", workspaceSlug: "sotrafret", token: "t3", expiresAt: future });
    store.save({ username: "amina", workspaceSlug: "sotrafret", token: "t4", expiresAt: future });
    store.logout({ username: "amina", workspaceSlug: "sotrafret" });
    const rebooted = new SessionStore(storage);
    expect(rebooted.getPeople()).toEqual([
      { username: "amina", workspaceSlug: "sotrafret" },
      { username: "admin", workspaceSlug: "sotrafret" },
      { username: "admin", workspaceSlug: "voyage-plus" },
    ]);
    expect(rebooted.getPeople("voyage-plus")).toEqual([{ username: "admin", workspaceSlug: "voyage-plus" }]);
  });

  it("keeps the names the server gave, for people who signed in here only", () => {
    const amina = { username: "amina", workspaceSlug: "sotrafret" };
    const names = { displayName: "Amina Bello", workspaceName: "Sotrafret" };
    store.namePerson(amina, names);
    expect(store.getPeople()).toEqual([]);
    store.save({ ...amina, token: "t1", expiresAt: future });
    store.namePerson(amina, names);
    store.save({ ...amina, token: "t2", expiresAt: future });
    expect(new SessionStore(storage).getPeople()).toEqual([{ ...amina, ...names }]);
  });

  it("keeps the twelve latest people", () => {
    for (let i = 1; i <= 13; i++) store.save({ username: `p${i}`, workspaceSlug: "sotrafret", token: `t${i}`, expiresAt: future });
    const names = store.getPeople().map((person) => person.username);
    expect(names).toHaveLength(12);
    expect(names[0]).toBe("p13");
    expect(names).not.toContain("p1");
  });

  it("takes a person off the phone with their session, and leaves the others", () => {
    const amina = { username: "amina", workspaceSlug: "sotrafret" };
    const bakary = { username: "bakary", workspaceSlug: "sotrafret" };
    store.save({ ...amina, token: "t1", expiresAt: future });
    store.save({ ...bakary, token: "t2", expiresAt: future });
    expect(store.forgetPerson(amina)).toBeUndefined();
    expect(store.getLastIdentity()).toEqual(bakary);
    expect(store.forgetPerson(bakary)).toBe("t2");
    expect(store.getPeople()).toEqual([]);
    expect(store.getLastIdentity()).toBeUndefined();
    expect(store.getActive()).toBeUndefined();
  });

  it("starts the list from what a phone used before it existed still holds", () => {
    storage.setItem(
      "routiq.sessions.v1",
      JSON.stringify({
        sessions: {
          "sotrafret:amina": { username: "amina", workspaceSlug: "sotrafret", token: "t1", expiresAt: future },
          "sotrafret:bakary": { username: "bakary", workspaceSlug: "sotrafret", token: "t2", expiresAt: future },
        },
        activeKey: "sotrafret:bakary",
        lastIdentity: { username: "bakary", workspaceSlug: "sotrafret" },
      }),
    );
    const upgraded = new SessionStore(storage);
    expect(upgraded.getActive()?.token).toBe("t2");
    expect(upgraded.getPeople().map((person) => person.username)).toEqual(["bakary", "amina"]);
    expect(upgraded.save({ username: "chantal", workspaceSlug: "sotrafret", token: "t3", expiresAt: future })).toEqual(["t1", "t2"]);
  });

  it("tolerates corrupted storage content", () => {
    storage.setItem("routiq.sessions.v1", "{not json");
    const recovered = new SessionStore(storage);
    expect(recovered.getActive()).toBeUndefined();
  });
});
