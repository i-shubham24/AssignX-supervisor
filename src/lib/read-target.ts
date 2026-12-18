import type { Message } from "@/types/domain";

/**
 * The newest message the viewer has to read in a thread: delivered or approved, and not
 * their own. Held and removed messages never move the read marker.
 */
export function readTarget(messages: ReadonlyArray<Message>, myId: string | null): Message | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    const own = typeof m.is_own === "boolean" ? m.is_own : Boolean(myId && m.sender_id === myId);
    if (!own && (m.state === "delivered" || m.state === "approved")) return m;
  }
  return null;
}
