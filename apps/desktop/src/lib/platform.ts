/// Whether to draw ⌘ or Ctrl in a shortcut hint.
///
/// Rendered rather than detected per-keystroke: [useHotkey](../hooks/useHotkey.ts)
/// accepts either modifier, so this only decides which symbol a tooltip shows.
export const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export const IS_WINDOWS =
  typeof navigator !== "undefined" && /^Win/.test(navigator.platform);

export const LOCAL_MACHINE = IS_WINDOWS ? "This PC" : "This Mac";
export const FILE_MANAGER = IS_WINDOWS ? "File Explorer" : "Finder";
export const SHOW_IN_FILES = `Show in ${FILE_MANAGER}`;

/// A Windows browser can be viewing a Mac or Linux server, where fx still runs.
export const IS_WINDOWS_DESKTOP = IS_WINDOWS &&
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
