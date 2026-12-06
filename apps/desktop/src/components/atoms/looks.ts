import { avatarSeed } from "@/lib/avatarSeed";

// The order assigns auto-generated seeds their model. Append new looks at the end.
export const ATOM_LOOKS = [
  "carbon", "pair", "elbow", "tripod", "tee", "compass",
  "spindle", "octa", "zigzag", "delta", "halo", "twin",
] as const;
export type AtomLook = typeof ATOM_LOOKS[number];

/** Existing UUIDs keep the original homepage model and their saved angle. */
export function atomLook(saved: string): AtomLook {
  if (saved.startsWith("auto-")) return ATOM_LOOKS[avatarSeed(saved) % ATOM_LOOKS.length];
  return ATOM_LOOKS.find((look) => look === saved) ?? "carbon";
}
