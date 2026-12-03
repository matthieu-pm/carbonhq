import { useCallback, useEffect, useRef, useState } from "react";

/// How long the pointer rests on a row before the first card opens.
export const CARD_OPEN_DELAY = 500;
/// How long after a card closes the next one still opens at once, which is
/// what carries the pointer from row to row without waiting again.
const WARM_MS = 400;

// Module state, since every sidebar row's card takes part in one warm run.
let closeShown: (() => void) | null = null;
let lastClosed = 0;

/// Open state for a sidebar hover card, handed to a Radix `HoverCard.Root`
/// whose own `openDelay` is 0. The first card waits for the pointer to rest;
/// once one is up, moving onto another chat or project swaps the card at once,
/// and the one left behind closes then rather than after its close delay.
export function useWarmHoverCard(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    setOpen(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    if (closeShown && closeShown !== close) closeShown();
    closeShown = close;
    return () => {
      if (closeShown === close) closeShown = null;
      lastClosed = Date.now();
    };
  }, [open, close]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const change = useCallback((next: boolean) => {
    window.clearTimeout(timer.current);
    if (!next) return setOpen(false);
    if (closeShown || Date.now() - lastClosed < WARM_MS) setOpen(true);
    else timer.current = window.setTimeout(() => setOpen(true), CARD_OPEN_DELAY);
  }, []);

  return [open, change];
}
