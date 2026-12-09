/** An id for a request the Mac must not carry out twice (a send, an upload): retries reuse it. */
export function newClientMsgId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
