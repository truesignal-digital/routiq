/**
 * What this phone remembers: the one session it holds, and the people who have
 * signed in on it, so the next one taps their name instead of typing a company
 * code and a username. Signing in always asks for the PIN, which is never kept.
 */
export interface Identity {
  username: string;
  workspaceSlug: string;
}

/** Someone who has signed in on this phone. The names are the server's (`/v1/me`), absent until it has answered once. */
export interface RememberedPerson extends Identity {
  displayName?: string;
  workspaceName?: string;
}

export interface StoredSession extends Identity {
  token: string;
  expiresAt: string;
  /**
   * Sign-in said the PIN was set by someone else: the app opens Choose your
   * PIN instead of the shell, before any read the API would refuse. Kept with
   * the session so a reload lands there too; cleared once the member chooses.
   */
  pinChangeRequired?: true;
}

interface PersistedShape {
  sessions: Record<string, StoredSession>;
  activeKey?: string;
  lastIdentity?: Identity;
  /** Most recent first. */
  people: RememberedPerson[];
}

const STORAGE_KEY = "routiq.sessions.v1";
const MOST_PEOPLE = 12;

function keyOf({ workspaceSlug, username }: Identity): string {
  return `${workspaceSlug}:${username}`;
}

function isSame(a: Identity, b: Identity): boolean {
  return keyOf(a) === keyOf(b);
}

function stillWorks(session: StoredSession): boolean {
  return Date.parse(session.expiresAt) > Date.now();
}

type Listener = () => void;

export class SessionStore {
  private state: PersistedShape;
  private listeners = new Set<Listener>();

  constructor(private storage: Storage) {
    this.state = readPersisted(storage);
  }

  getSession(identity: Identity): StoredSession | undefined {
    return this.state.sessions[keyOf(identity)];
  }

  getActive(): StoredSession | undefined {
    const { activeKey } = this.state;
    if (activeKey === undefined) return undefined;
    const session = this.state.sessions[activeKey];
    return session !== undefined && stillWorks(session) ? session : undefined;
  }

  getToken(): string | undefined {
    return this.getActive()?.token;
  }

  /** Last-used identity for prefilling login — survives logout and expiry. */
  getLastIdentity(): Identity | undefined {
    return this.state.lastIdentity;
  }

  /** The people to offer at sign-in: this company's when a link or a scan names one. */
  getPeople(workspaceSlug?: string): RememberedPerson[] {
    return this.state.people.filter((person) => workspaceSlug === undefined || person.workspaceSlug === workspaceSlug);
  }

  /**
   * Makes this the phone's only session. Returns the tokens it replaced that
   * still work, for the caller to end on the server. Read from storage, not
   * from memory: another tab may have signed someone in since this one opened.
   */
  save(session: StoredSession): string[] {
    const { username, workspaceSlug } = session;
    const kept = readPersisted(this.storage);
    const known = kept.people.find((person) => isSame(person, session)) ?? { username, workspaceSlug };
    this.state = {
      sessions: { [keyOf(session)]: session },
      activeKey: keyOf(session),
      lastIdentity: { username, workspaceSlug },
      people: [known, ...kept.people.filter((person) => person !== known)].slice(0, MOST_PEOPLE),
    };
    this.persist();
    return Object.values(kept.sessions)
      .filter((earlier) => earlier.token !== session.token && stillWorks(earlier))
      .map((earlier) => earlier.token);
  }

  /** The names `/v1/me` gave for someone who signed in here. */
  namePerson(identity: Identity, names: { displayName: string; workspaceName: string }): void {
    const known = this.state.people.find((person) => isSame(person, identity));
    if (known === undefined) return;
    if (known.displayName === names.displayName && known.workspaceName === names.workspaceName) return;
    const named = { ...known, displayName: names.displayName, workspaceName: names.workspaceName };
    this.state = { ...this.state, people: this.state.people.map((person) => (person === known ? named : person)) };
    this.persist();
  }

  /** Takes someone off this phone. Returns their token if the phone still held one that works. */
  forgetPerson(identity: Identity): string | undefined {
    const session = this.getSession(identity);
    this.logout(identity);
    const { lastIdentity, ...rest } = this.state;
    this.state = {
      ...rest,
      ...(lastIdentity === undefined || isSame(lastIdentity, identity) ? {} : { lastIdentity }),
      people: rest.people.filter((person) => !isSame(person, identity)),
    };
    this.persist();
    return session !== undefined && stillWorks(session) ? session.token : undefined;
  }

  /** The member chose their own PIN: the shell may open for this session. */
  pinChosen(): void {
    const { activeKey } = this.state;
    const session = activeKey === undefined ? undefined : this.state.sessions[activeKey];
    if (activeKey === undefined || session?.pinChangeRequired === undefined) return;
    const { pinChangeRequired: _done, ...rest } = session;
    this.state = { ...this.state, sessions: { ...this.state.sessions, [activeKey]: rest } };
    this.persist();
  }

  /** From storage too: a tab whose session was replaced in another must not take the new one down with it. */
  logout(identity: Identity): void {
    const { activeKey, ...kept } = readPersisted(this.storage);
    const sessions = { ...kept.sessions };
    delete sessions[keyOf(identity)];
    this.state = {
      ...kept,
      sessions,
      ...(activeKey === undefined || activeKey === keyOf(identity) ? {} : { activeKey }),
    };
    this.persist();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private persist(): void {
    this.storage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    for (const listener of this.listeners) listener();
  }
}

function readPersisted(storage: Storage): PersistedShape {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw === null) return { sessions: {}, people: [] };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return { sessions: {}, people: [] };
    const shape = parsed as Partial<PersistedShape>;
    const sessions = shape.sessions ?? {};
    return {
      sessions,
      people: shape.people ?? peopleBefore(sessions, shape.lastIdentity),
      ...(shape.activeKey === undefined ? {} : { activeKey: shape.activeKey }),
      ...(shape.lastIdentity === undefined ? {} : { lastIdentity: shape.lastIdentity }),
    };
  } catch {
    return { sessions: {}, people: [] };
  }
}

/** A phone last used before the list existed: whoever it still holds, the last one first. */
function peopleBefore(sessions: Record<string, StoredSession>, last: Identity | undefined): RememberedPerson[] {
  const others = Object.values(sessions).filter((session) => last === undefined || !isSame(session, last));
  return [...(last === undefined ? [] : [last]), ...others].map(({ username, workspaceSlug }) => ({ username, workspaceSlug }));
}
