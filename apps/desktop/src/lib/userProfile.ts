import { readLocalStorage } from "@/hooks/useLocalStorage";

export type UserProfile = { name: string; avatar: string | null };

const KEY = "carbon.user-profile";
export const MAX_PROFILE_NAME_LENGTH = 80;
const DEFAULT_PROFILE: UserProfile = { name: "", avatar: null };

export function readUserProfile(): UserProfile {
  const saved = readLocalStorage<unknown>(KEY, null);
  if (!saved || typeof saved !== "object") return DEFAULT_PROFILE;
  const name = "name" in saved && typeof saved.name === "string" ? saved.name : "";
  const avatar = "avatar" in saved && typeof saved.avatar === "string" &&
    saved.avatar.startsWith("data:image/png;base64,") ? saved.avatar : null;
  return { name, avatar };
}

export function saveUserProfile(profile: UserProfile): void {
  localStorage.setItem(KEY, JSON.stringify(profile));
}
