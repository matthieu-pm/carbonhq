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
  // Only the newest read may land, and none in flight while a save started or
  // ran: its answer may predate the save. A change another client makes after
  // the save still lands, as a later `board_changed`, since the server answers
  // the save and sends events in order on one socket.
  const latestRead = useRef(0);
  const saveEpoch = useRef(0);
  const saving = useRef(0);
  const synced = useRef(false);

  // The cache and what is on screen move together, or a discarded answer
  // leaves the next launch drawing a profile the rail never showed.
  const accept = useCallback((next: UserProfile) => {
    saveUserProfile(next);
    setProfile((shown) => sameProfile(shown, next) ? shown : next);
  }, []);

  useEffect(() => {
    let active = true;
    const load = () => {
      const read = ++latestRead.current;
      const epoch = saveEpoch.current;
      const quiet = saving.current === 0;
      (synced.current ? fetchOwnerProfile() : syncOwnerProfile()).then((server) => {
        synced.current = true;
        if (active && quiet && read === latestRead.current && epoch === saveEpoch.current) accept(server);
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
  }, [accept]);

  const save = useCallback(async (next: UserProfile) => {
    saving.current++;
    saveEpoch.current++;
    try {
      let saved: UserProfile;
      try {
        saved = await setOwnerProfile(next);
      } catch (reason) {
        if (!/unknown command/i.test(String(reason))) throw reason;
        // A server too old to keep a profile leaves the cache as its only copy.
        if (!saveUserProfile(next)) throw new Error("This device's storage is full.");
        saved = next;
      }
      accept(saved);
    } finally {
      saving.current--;
      saveEpoch.current++;
    }
  }, [accept]);

  return [profile, save] as const;
}
