import { createContext, type RefObject } from "react";
import type { AtomPresence } from "./types";

export const AtomConversation = createContext<{
  editor: RefObject<HTMLDivElement | null>;
  sessionId: string;
  look: string;
  presence: AtomPresence;
} | null>(null);
