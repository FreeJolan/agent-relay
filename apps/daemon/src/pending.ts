/**
 * Questions and approvals an agent is blocked on, held open by a hook process
 * (see hooks-server.ts) until the phone answers, the desktop answers first, or
 * the hold is released.
 */
import { randomUUID } from 'node:crypto';
import type { PendingInteraction } from '@agent-relay/protocol';

export type Resolution =
  | { kind: 'answer'; answers: Record<string, string> }
  | { kind: 'decide'; allow: boolean; message?: string }
  /** No decision from the phone: the hook returns without one. */
  | { kind: 'release'; reason: string };

/** A PendingInteraction without the fields the store assigns. */
export type NewPending = PendingInteraction extends infer P ? (P extends unknown ? Omit<P, 'id' | 'createdAt'> : never) : never;

interface Entry {
  sessionId: string;
  item: PendingInteraction;
  resolve: (resolution: Resolution) => void;
}

export class PendingStore {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  /** Registers an interaction; the promise settles exactly once. */
  add(sessionId: string, pending: NewPending): { item: PendingInteraction; done: Promise<Resolution> } {
    const item = { ...pending, id: randomUUID(), createdAt: Date.now() } as PendingInteraction;
    let resolve!: (resolution: Resolution) => void;
    const done = new Promise<Resolution>((r) => (resolve = r));
    this.entries.set(item.id, {
      sessionId,
      item,
      resolve: (resolution) => {
        if (!this.entries.delete(item.id)) return; // already settled
        resolve(resolution);
        this.changed();
      },
    });
    this.changed();
    return { item, done };
  }

  /** The newest interaction for a session (one is shown at a time). */
  forSession(sessionId: string): PendingInteraction | undefined {
    let newest: PendingInteraction | undefined;
    for (const entry of this.entries.values()) {
      if (entry.sessionId === sessionId && (!newest || entry.item.createdAt > newest.createdAt)) newest = entry.item;
    }
    return newest;
  }

  get(pendingId: string): { sessionId: string; item: PendingInteraction } | undefined {
    const entry = this.entries.get(pendingId);
    return entry && { sessionId: entry.sessionId, item: entry.item };
  }

  all(): { sessionId: string; item: PendingInteraction }[] {
    return [...this.entries.values()].map(({ sessionId, item }) => ({ sessionId, item }));
  }

  /** Returns false when the interaction is gone (answered elsewhere, released, expired). */
  resolve(pendingId: string, resolution: Resolution): boolean {
    const entry = this.entries.get(pendingId);
    if (!entry) return false;
    entry.resolve(resolution);
    return true;
  }
}
