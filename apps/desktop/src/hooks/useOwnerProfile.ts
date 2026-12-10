import { useCallback, useEffect, useRef, useState } from "react";

import { listen, LOCAL } from "@/lib/transport";
import {
  fetchOwnerProfile, readUserProfile, sameProfile, saveUserProfile, setOwnerProfile, syncOwnerProfile,
  type UserProfile,
} from "@/lib/userProfile";

/// The user's profile as the rail and Settings show it: this device's cache at
/// first, then the Carbon server's once it answers, kept current as another
/// client changes it. A server too old to keep one leaves the cache in charge.
export function useOwnerProfile() {
  const [profile, setProfile] = useState(readUserProfile);
  // A read started before a save must not land over it.
  const revision = useRef(0);
  const synced = useRef(false);

  useEffect(() => {
    let active = true;
    const load = () => {
      const current = ++revision.current;
      const read = synced.current
        ? fetchOwnerProfile().then((server) => { saveUserProfile(server); return server; })
        : syncOwnerProfile().then((server) => { saveUserProfile(server); return server; });
      read.then((server) => {
        synced.current = true;
        if (active && current === revision.current) setProfile((shown) => sameProfile(shown, server) ? shown : server);
      }, () => {});
    };
    load();
    // A profile change arrives as `board_changed` naming no channel.
    const changed = listen<{ channels?: string[] } | null>("board_changed", ({ server, payload }) => {
      if (server === LOCAL && !payload?.channels?.length) load();
    });
    const reconnect = listen("live_state", ({ server }) => {
      if (server === LOCAL) load();
    });
    return () => {
      active = false;
      for (const subscription of [changed, reconnect]) void subscription.then((stop) => stop(), () => {});
    };
  }, []);

  const save = useCallback(async (next: UserProfile) => {
    ++revision.current;
    let saved: UserProfile;
    try {
      saved = await setOwnerProfile(next);
    } catch (reason) {
      if (!/unknown command/i.test(String(reason))) throw reason;
      saved = next;
    }
    saveUserProfile(saved);
    setProfile(saved);
  }, []);

  return [profile, save] as const;
}
