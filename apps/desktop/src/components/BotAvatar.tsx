import { memo, useEffect, useRef } from "react";
import { mountAvatar, type MountedAvatar } from "open-bot-avatar/dom";

import { botAvatar } from "@/lib/botAvatars";
import { cn } from "@/lib/utils";
import "./BotAvatar.css";

// A character's first draw builds its volume, ~50ms, cached for later draws.
// Mounted with the transcript, every new character in a session paid that
// inside the frame the session opened in. So mounts wait for the paint and
// then go one per frame, each new character's cost landing in a frame of its own.
const waiting: Array<() => void> = [];
let draining = false;

function mountSoon(mount: () => void) {
  waiting.push(mount);
  if (draining) return;
  draining = true;
  const step = () => {
    // A mount that throws must not stop the queue, or no avatar mounts again.
    try {
      waiting.shift()?.();
    } finally {
      if (waiting.length) requestAnimationFrame(() => setTimeout(step));
      else draining = false;
    }
  };
  // The frame after next: a timeout queued from rAF runs once that frame painted.
  requestAnimationFrame(() => setTimeout(step));
}

/// One character everywhere, with animation owned by the renderer rather than React.
export default memo(function BotAvatar({ seed, working = false, className }: {
  seed: string;
  working?: boolean;
  className?: string;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const avatar = useRef<MountedAvatar | null>(null);
  const previous = useRef({ seed, working });
  const turns = useRef(0);
  const pose = useRef(working);
  pose.current = working;
  const { definition, color } = botAvatar(seed);

  useEffect(() => {
    let gone = false;
    mountSoon(() => {
      if (gone || !host.current) return;
      const still = pose.current;
      avatar.current = mountAvatar(host.current, {
        definition, color, label: "", reducedMotion: "system", mood: still ? "idle" : "thinking", still,
      });
    });
    return () => {
      gone = true;
      avatar.current?.destroy();
      avatar.current = null;
    };
  }, [definition, color]);

  useEffect(() => {
    // The former working pose is idle now; working keeps the body still for the eye scan.
    avatar.current?.update({ mood: working ? "idle" : "thinking", still: working });
    if (previous.current.seed === seed && previous.current.working !== working) {
      turns.current += 1;
      host.current!.style.rotate = `${turns.current * 360}deg`;
    }
    previous.current = { seed, working };
  }, [working, definition, color, seed]);

  return <span ref={host} aria-hidden data-bot-avatar={definition.id} data-working={working}
    className={cn("inline-block size-6 shrink-0 align-middle", className)} />;
});
