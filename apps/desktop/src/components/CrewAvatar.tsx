import { memo } from "react";
import { BotAvatar, type BotAvatarState } from "bot-avatars";

import { useTheme } from "@/hooks/useTheme";
import { crewAvatar } from "@/lib/crewAvatars";
import { cn } from "@/lib/utils";

/// A crew session's 3D character, the same shape wherever that session is named.
export default memo(function CrewAvatar({ sessionId, state = "default", size = 24, className }: {
  sessionId: string;
  state?: BotAvatarState;
  size?: number;
  className?: string;
}) {
  const { type, seed } = crewAvatar(sessionId);
  // The library's `auto` reads `data-theme`, which here names the palette, and
  // finds no `light` class in light mode, so it would follow the OS instead.
  const { resolvedMode } = useTheme();
  // The canvas overscans with inline negative margins for hops and fur, so the
  // wrapper is what layout sees: a parent's `space-x` or margin can't move it.
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 align-middle", className)}
      style={{ width: size, height: size }}>
      <BotAvatar type={type} seed={seed} state={state} size={size} theme={resolvedMode} aria-hidden />
    </span>
  );
});
