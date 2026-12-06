import type { BotAvatarState, BotAvatarType } from "bot-avatars";

import { avatarSeed } from "./avatarSeed";

// Our own copy, not the library's `botAvatarTypes`: a reorder or a new shape
// upstream would hand every existing crew session a different character.
// Append only.
export const CREW_AVATAR_TYPES: readonly BotAvatarType[] = [
  "clover", "flower", "triangle", "square", "blob", "ghost", "circle", "drop", "star",
  "droid", "mech", "alien", "hexagon", "cat", "cloud", "pill", "pebble", "puddle",
];

/// A crew session's character, fixed by its id so it survives retitles and reloads.
/// `seed` staggers blinks so a stack of siblings does not blink in unison.
export function crewAvatar(sessionId: string) {
  const hash = avatarSeed(sessionId);
  return {
    type: CREW_AVATAR_TYPES[hash % CREW_AVATAR_TYPES.length],
    seed: avatarSeed(`${sessionId}:seed`) / 2 ** 32,
  };
}

/// Busy hops, a finished member sleeps, and one waiting on the reader looks around.
export function crewAvatarState({ busy, asking }: { busy: boolean; asking: boolean }): BotAvatarState {
  if (asking) return "default";
  return busy ? "working" : "sleeping";
}
