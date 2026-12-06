import { useSyncExternalStore } from "react";

/// Asks with an answer already on its way, keyed by session and request.
///
/// One ask can be drawn in two places — the task session's own transcript and
/// the chat of the Atom that started it — and each card's own "sent" state
/// knows nothing of the other's. This set is what both read, so the second copy
/// stops taking clicks the moment the first is answered, before the decision
/// event that retires both has come back.
///
/// Module-level for `earlyEvents`'s reason: the cards sit in separate trees,
/// and the answer path runs outside any of them. Never pruned on the decision:
/// the task's copy lingers a beat after it (`CARD_EXIT_MS`), and a dropped
/// claim would re-enable its buttons for that beat. Request ids are minted
/// per ask, so a kept one can never shadow a new question.
const claimed = new Set<string>();
const listeners = new Set<() => void>();

const keyOf = (sessionId: string, requestId: string) => `${sessionId}\n${requestId}`;

const changed = () => listeners.forEach((listener) => listener());

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/// Whether an answer to this ask has been sent from any copy of its card.
export const askClaimed = (sessionId: string, requestId: string) =>
  claimed.has(keyOf(sessionId, requestId));

/// `askClaimed` as a React subscription, for a card to grey out when its other
/// copy is answered.
export function useAskClaimed(sessionId: string, requestId: string) {
  return useSyncExternalStore(subscribe, () => askClaimed(sessionId, requestId));
}

/// The server's two ways of saying a request is no longer open: another client
/// answered it first (the pending entry is gone), or its child exited and took
/// the question with it. Neither is the reader's mistake, so neither is an error
/// to show. Matched on text, since that is all `invoke` carries back.
export const askClosed = (error: unknown) =>
  /no pending permission request|no running session/.test(String(error));

/// What became of an answer: delivered, dropped as a second answer to an ask
/// already answered here, or refused because the ask had already closed.
export type AnswerOutcome = "sent" | "duplicate" | "closed";

/// Sends one answer per ask, whichever copy of the card it came from.
///
/// The claim is taken before the send, so a click on the other copy during the
/// round trip finds it and sends nothing. A real failure gives the claim back,
/// so the reader can try again; a closed ask keeps it, since there is nothing
/// left to answer.
export async function answerOnce(
  sessionId: string,
  requestId: string,
  send: () => Promise<unknown>,
): Promise<AnswerOutcome> {
  const key = keyOf(sessionId, requestId);
  if (claimed.has(key)) return "duplicate";
  claimed.add(key);
  changed();
  try {
    await send();
    return "sent";
  } catch (error) {
    if (askClosed(error)) return "closed";
    claimed.delete(key);
    changed();
    throw error;
  }
}
