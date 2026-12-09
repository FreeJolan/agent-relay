/**
 * Sends the phone's messages. A message is on screen the moment Send is tapped (SessionStore's
 * outgoing list); here it is uploaded and sent, keeps going when its screen closes, and stays with a
 * retry when it fails. A retry reuses the message's id, so the Mac never sends it twice.
 */
import type { Delivered, OutgoingMessage, SessionStore } from '@agent-relay/client';
import { haptic } from '../haptics';
import { newClientMsgId } from './ids';
import { seedImage } from './images';
import type { ActionResult, useRelay } from './RelayProvider';
import { uploadImage, type PreparedImage } from './uploads';
import { daemonAtLeast } from './versions';

type Act = ReturnType<typeof useRelay>['act'];

export interface Draft {
  sessionId: string;
  text: string;
  images: PreparedImage[];
  placement: OutgoingMessage['placement'];
}

export class Outbox {
  /** What is needed to send (again): the images themselves, their upload ids, the id the Mac knows it by. */
  private readonly drafts = new Map<string, { draft: Draft; uploads: (string | undefined)[]; clientMsgId: string }>();
  /** One send at a time per session, in the order they were made: the agent gets them in that order. */
  private readonly lines = new Map<string, Promise<void>>();

  constructor(
    private readonly store: SessionStore,
    private readonly act: Act,
  ) {}

  send(draft: Draft): string {
    const id = newClientMsgId();
    this.drafts.set(id, { draft, uploads: [], clientMsgId: id });
    // A message after a stop: the turn it would join is gone, whatever the list still says.
    this.store.dropLocal(draft.sessionId, 'status');
    this.store.addOutgoing({
      id,
      sessionId: draft.sessionId,
      text: draft.text,
      images: draft.images.map((image) => ({ uri: image.uri, width: image.width, height: image.height })),
      createdAt: Date.now(),
      placement: draft.placement,
      state: 'sending',
    });
    this.enqueue(id, draft.sessionId);
    return id;
  }

  retry(id: string): void {
    const entry = this.drafts.get(id);
    if (!entry) return;
    // A daemon before 0.9.1 remembers a failed send under its id and would answer a retry with the
    // same failure.
    if (!daemonAtLeast(this.store.machine?.daemonVersion, '0.9.1')) entry.clientMsgId = newClientMsgId();
    this.store.updateOutgoing(id, { state: 'sending', error: undefined });
    this.enqueue(id, entry.draft.sessionId);
  }

  /** A failed message back to the composer, to change it. */
  takeBack(id: string): Draft | undefined {
    const entry = this.drafts.get(id);
    this.discard(id);
    return entry?.draft;
  }

  discard(id: string): void {
    this.drafts.delete(id);
    this.store.removeOutgoing(id);
  }

  /** The message is in the agent's history now. Its images are on the phone already: no need to fetch them. */
  delivered({ message, event, exact }: Delivered): void {
    const entry = this.drafts.get(message.id);
    this.drafts.delete(message.id);
    const images = entry?.draft.images ?? [];
    if (!exact || !event.images?.length || event.images.length !== images.length) return;
    event.images.forEach((ref, i) => {
      const image = images[i]!;
      seedImage(message.sessionId, { id: ref.id }, { uri: `data:image/jpeg;base64,${image.base64}`, width: image.width, height: image.height });
    });
  }

  /** Forgets what is no longer on screen (shown in history, given up on, unpaired). */
  prune(): void {
    for (const [id, { draft }] of this.drafts) {
      if (!this.store.outgoing(draft.sessionId).some((m) => m.id === id)) this.drafts.delete(id);
    }
  }

  private enqueue(id: string, sessionId: string): void {
    const next = (this.lines.get(sessionId) ?? Promise.resolve()).then(() => this.deliver(id));
    this.lines.set(sessionId, next);
    void next.finally(() => {
      if (this.lines.get(sessionId) === next) this.lines.delete(sessionId);
    });
  }

  /** Uploads and sends; never throws (a failure is shown on the message). */
  private async deliver(id: string): Promise<void> {
    const entry = this.drafts.get(id);
    if (!entry) return;
    const { draft } = entry;
    let result: ActionResult;
    try {
      const ids: string[] = [];
      for (const [index, image] of draft.images.entries()) {
        let uploadId = entry.uploads[index];
        if (!uploadId) {
          uploadId = await uploadImage(this.act, image, (fraction) => this.store.updateOutgoing(id, { progress: (index + fraction) / draft.images.length }));
          entry.uploads[index] = uploadId;
        }
        ids.push(uploadId);
      }
      result = await this.act({
        type: 'send_message',
        sessionId: draft.sessionId,
        text: draft.text,
        mode: draft.placement === 'steer' ? 'now' : 'queue',
        clientMsgId: entry.clientMsgId,
        ...(ids.length ? { images: ids } : {}),
      });
    } catch (err) {
      result = { ok: false, ...(err instanceof Error && err.message ? { error: err.message } : {}) };
    }
    // Shown in history meanwhile, or discarded: nothing left to update.
    if (!this.drafts.has(id)) return;
    if (result.ok) {
      const delivery = result.detail === 'user' || result.detail === 'system' ? result.detail : undefined;
      this.store.updateOutgoing(id, { state: 'sent', sentAt: Date.now(), progress: undefined, delivery });
    } else {
      haptic.error();
      // No reason given: the screen says "Couldn't send".
      this.store.updateOutgoing(id, { state: 'failed', progress: undefined, error: result.error });
    }
  }
}
