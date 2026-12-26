import type { ArrangeMyDashboardPayload, DashboardLayoutResponse } from "@routiq/contracts";
import type { CommandClient } from "../commands/client.js";
import { createCommandIntent } from "../commands/intent.js";
import { sameLayout, type DashboardLayout } from "./layout-cards.js";

/** What the person did, for the words of the message that says it is saved. */
export type LayoutChange =
  | { kind: "moved" | "removed" | "added"; name: string }
  | { kind: "standard" | "undone" };

export interface UnsavedLayout {
  /** Null is the standard Dashboard. */
  cards: DashboardLayout | null;
  status: "saving" | "failed" | "conflict" | "saved";
  /** The version a `saved` one was stored as: a read at least that new replaces it. */
  version?: number;
  /** Why it was not saved. */
  code?: string;
}

/** What the server holds. */
interface StoredLayout {
  cards: DashboardLayout | null;
  version: number;
}

export interface LayoutSaverDeps {
  client: CommandClient;
  /** Reads the layout again and gives the page what it read. */
  reread: () => Promise<DashboardLayoutResponse>;
  onSaved: (change: LayoutChange, undo: () => void) => void;
  onFailed: (code: string) => void;
}

/**
 * Sends the arrangement of one person's Dashboard, one save at a time and the
 * latest one last. What is not saved yet lives here rather than in the page,
 * so leaving the Dashboard and coming back still shows it, with why it waits.
 */
export class LayoutSaver {
  private unsaved: UnsavedLayout | undefined;
  private version = 0;
  private running = false;
  private change: LayoutChange = { kind: "undone" };
  private undoTo: DashboardLayout | null = null;
  /** Sent, and no answer came: the server may hold it all the same. */
  private unanswered: { cards: DashboardLayout | null } | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly intent;

  constructor(private readonly deps: LayoutSaverDeps) {
    this.intent = createCommandIntent<ArrangeMyDashboardPayload>(deps.client, "arrange-my-dashboard", 1);
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  readonly current = (): UnsavedLayout | undefined => this.unsaved;

  arrange(cards: DashboardLayout | null, change: LayoutChange, saved: StoredLayout): void {
    if (this.unsaved === undefined) this.undoTo = saved.cards;
    else if (this.unsaved.status === "saved") this.undoTo = this.unsaved.cards;
    this.version = Math.max(this.version, saved.version);
    this.change = change;
    // Someone else's arrangement is waiting for an answer: this one joins the question.
    const conflict = this.unsaved?.status === "conflict";
    this.show({ cards, status: conflict ? "conflict" : "saving" });
    if (!conflict) void this.send();
  }

  retry(): void {
    if (this.unsaved?.status !== "failed") return;
    this.show({ cards: this.unsaved.cards, status: "saving" });
    void this.send();
  }

  /** Over the arrangement made on another device. */
  keepMine(): void {
    if (this.unsaved?.status !== "conflict") return;
    this.show({ cards: this.unsaved.cards, status: "saving" });
    void this.send();
  }

  takeOther(): void {
    this.show(undefined);
  }

  private show(next: UnsavedLayout | undefined): void {
    this.unsaved = next;
    for (const listener of this.listeners) listener();
  }

  private async send(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.unsaved?.status === "saving") await this.sendOnce(this.unsaved.cards);
    } finally {
      this.running = false;
    }
  }

  private async sendOnce(cards: DashboardLayout | null): Promise<void> {
    const result = await this.deps.client
      .submit(this.intent.current({ cards: cards === null ? null : [...cards] }, { expectedVersion: this.version }))
      .catch(() => ({ ok: false as const, code: "NETWORK_ERROR" }));
    if (result.ok) {
      this.version = result.outcome.rowVersion;
      this.unanswered = undefined;
      if (this.unsaved?.cards !== cards) return;
      const undoTo = this.undoTo;
      const saved = { cards, version: this.version };
      this.deps.onSaved(this.change, () => this.arrange(undoTo, { kind: "undone" }, saved));
      const read = await this.deps.reread().catch(() => undefined);
      if (this.unsaved?.cards !== cards) {
        this.undoTo = cards;
        return;
      }
      // Without the read the page would go back to what it held before: keep showing what was saved.
      this.show(read === undefined ? { cards, status: "saved", version: this.version } : undefined);
      return;
    }
    if (result.code === "VERSION_CONFLICT") {
      const other = await this.deps.reread().catch(() => undefined);
      if (other === undefined) return this.fail("NETWORK_ERROR");
      this.version = other.version;
      const mine = this.unanswered !== undefined && sameLayout(other.cards, this.unanswered.cards);
      this.unanswered = undefined;
      if (mine || this.unsaved === undefined) return;
      this.show({ cards: this.unsaved.cards, status: "conflict" });
      return;
    }
    if (result.code === "NETWORK_ERROR") this.unanswered = { cards };
    this.fail(result.code);
  }

  private fail(code: string): void {
    if (this.unsaved === undefined) return;
    this.show({ cards: this.unsaved.cards, status: "failed", code });
    this.deps.onFailed(code);
  }
}
