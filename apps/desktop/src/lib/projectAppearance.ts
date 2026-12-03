import { PROFILE_COLORS, PROFILE_ICONS, type ProfileAppearance } from "@/lib/profileAppearance";
import type { Project } from "@/types/events";

/// A project's sidebar mark, drawn from the profile icon set. The file stores
/// plain strings, so a name this build cannot spell falls back to a gray folder
/// rather than failing the row.
export function projectAppearance(project: Pick<Project, "icon" | "color">): ProfileAppearance {
  const icon = PROFILE_ICONS.find((i) => i === project.icon) ?? "folder";
  const color = PROFILE_COLORS.find((c) => c.id === project.color)?.id ?? "gray";
  return { icon, color };
}
