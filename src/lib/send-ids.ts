import { newIdempotencyKey } from "@/api/client";

/**
 * One clientMessageId per message the operator wrote. A retry of the same text after a
 * failure or a timeout gets the same id, so the backend returns the original message
 * instead of a second copy. `clear()` after a confirmed send or once the message is queued.
 */
export function createSendIds(make: () => string = () => newIdempotencyKey("msg")) {
  let pending: { body: string; id: string } | null = null;
  return {
    idFor(body: string): string {
      if (pending?.body !== body) pending = { body, id: make() };
      return pending.id;
    },
    clear(): void {
      pending = null;
    },
  };
}
