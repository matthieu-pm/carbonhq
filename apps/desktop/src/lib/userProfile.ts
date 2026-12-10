import { readLocalStorage } from "@/hooks/useLocalStorage";
import { invoke, LOCAL } from "@/lib/transport";

export type UserProfile = { name: string; avatar: string | null };

const KEY = "carbon.user-profile";
/// Set once this device's profile has met the server's, so a profile cleared
/// on another client is never pushed back up from this device's cache.
const SYNCED_KEY = "carbon.user-profile.synced";
export const MAX_PROFILE_NAME_LENGTH = 80;
const DEFAULT_PROFILE: UserProfile = { name: "", avatar: null };
const PNG = "data:image/png;base64,";

function asProfile(saved: unknown): UserProfile {
  if (!saved || typeof saved !== "object") return DEFAULT_PROFILE;
  const name = "name" in saved && typeof saved.name === "string" ? saved.name : "";
  const avatar = "avatar" in saved && typeof saved.avatar === "string" &&
    saved.avatar.startsWith(PNG) ? saved.avatar : null;
  return { name, avatar };
}

/** The profile cached on this device: what the rail shows before the server answers. */
export function readUserProfile(): UserProfile {
  return asProfile(readLocalStorage<unknown>(KEY, null));
}

export function saveUserProfile(profile: UserProfile): void {
  localStorage.setItem(KEY, JSON.stringify(profile));
}

export function isEmptyProfile(profile: UserProfile): boolean {
  return !profile.name.trim() && !profile.avatar;
}

export function sameProfile(a: UserProfile, b: UserProfile): boolean {
  return a.name === b.name && a.avatar === b.avatar;
}

/** The Board owner's profile as the Carbon server keeps it; `name` is "" when unset. */
export async function fetchOwnerProfile(): Promise<UserProfile> {
  return asProfile(await invoke<unknown>("board_owner_profile", undefined, LOCAL));
}

/** Saves the profile on the Carbon server, which answers with what it kept (name trimmed). */
export async function setOwnerProfile(profile: UserProfile): Promise<UserProfile> {
  return asProfile(await invoke<unknown>("board_owner_profile_set", { name: profile.name, avatar: profile.avatar }, LOCAL));
}

/// What a first read of the server's profile settles: the server's profile
/// wins, except that a device holding a profile the server has never seen
/// pushes it up, once.
export async function syncOwnerProfile(): Promise<UserProfile> {
  const server = await fetchOwnerProfile();
  const cached = readUserProfile();
  if (isEmptyProfile(server) && !isEmptyProfile(cached) && localStorage.getItem(SYNCED_KEY) !== "1") {
    const saved = await setOwnerProfile(cached);
    localStorage.setItem(SYNCED_KEY, "1");
    saveUserProfile(saved);
    return saved;
  }
  localStorage.setItem(SYNCED_KEY, "1");
  saveUserProfile(server);
  return server;
}
