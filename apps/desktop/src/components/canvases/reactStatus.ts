import { useSyncExternalStore } from "react";

/** What a mounted React layer's frame last reported. The board writes it; the inspector reads it. */
export type FrameStatus =
  | { state: "loading" }
  | { state: "running"; error?: string }
  | { state: "failed"; error: string };

const statuses = new Map<string, FrameStatus>();
const listeners = new Set<() => void>();

export function setFrameStatus(id: string, status: FrameStatus | null) {
  if (status) statuses.set(id, status);
  else statuses.delete(id);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** `undefined` while the layer is off screen, since its frame only runs while drawn. */
export function useFrameStatus(id: string) {
  return useSyncExternalStore(subscribe, () => statuses.get(id));
}
