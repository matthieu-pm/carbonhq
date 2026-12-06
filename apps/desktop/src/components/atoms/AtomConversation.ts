import { createContext } from "react";
import type { AtomPresence } from "./types";

export const AtomConversation = createContext<{
  sessionId: string;
  look: string;
  presence: AtomPresence;
} | null>(null);
