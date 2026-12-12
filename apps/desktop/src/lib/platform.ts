/// The host platform controls native labels and shortcut hints.
export const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export const LOCAL_MACHINE = IS_MAC ? "This Mac" : "This computer";
export const LOCAL_MACHINE_LOWER = IS_MAC ? "this Mac" : "this computer";
export const FILE_MANAGER = IS_MAC ? "Finder" : "file manager";
export const SHOW_IN_FILES = IS_MAC ? "Show in Finder" : "Show in file manager";

const MODIFIER_CAPS: Record<string, string> = { "⌘": "Ctrl", "⌥": "Alt", "⌃": "Ctrl", "⇧": "Shift" };

/// Expand the compact Mac notation used by canvas menu hints on other hosts.
export function shortcutCaps(keys: string): string[] {
  return Array.from(keys).map((key) => IS_MAC ? key : (MODIFIER_CAPS[key] ?? key));
}
