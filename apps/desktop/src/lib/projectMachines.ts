import { basename } from "@/lib/format";
import { projectFolders } from "@/lib/projectFolders";
import { displayPath, LOCAL, qualify, serverOfPath } from "@/lib/transport";
import type { Project } from "@/types/events";

export type MachineProject = Project & {
  machines?: Project[];
  lookupFolders?: string[];
  preferredPath?: string;
};

export function machinesOf(project: MachineProject) {
  return project.machines ?? [project];
}

export function preferredPath(project: MachineProject) {
  return project.preferredPath ?? project.path;
}

export function groupFor(projects: MachineProject[], path: string | null) {
  return projects.find((project) => machinesOf(project).some((p) => p.path === path));
}

// The grouped record is for navigation only. Its lookup roots span servers and
// must never be sent as one project's source folders.
export function groupProjects(projects: Project[], recent: string[] = []): MachineProject[] {
  const groups = new Map<string, Project[]>();
  for (const p of projects) {
    const key = JSON.stringify([p.space, p.name]);
    const group = groups.get(key);
    if (group) group.push(p);
    else groups.set(key, [p]);
  }
  const rank = new Map(recent.map((path, i) => [path, i]));
  const result = new Map<string, MachineProject>();
  for (const group of groups.values()) {
    // Two checkouts on the same machine make the name ambiguous.
    if (group.length < 2 || new Set(group.map((p) => serverOfPath(p.path))).size !== group.length) {
      for (const p of group) result.set(p.path, p);
      continue;
    }
    // A reconnect moves that server's records to the end of the merged list.
    // Keep the sidebar key, pin and edit root stable through that reorder.
    const machines = group.sort((a, b) => {
      const first = serverOfPath(a.path);
      const second = serverOfPath(b.path);
      return first === LOCAL ? -1 : second === LOCAL ? 1 : first.localeCompare(second);
    });
    const primary = machines[0];
    const preferred = machines.reduce((a, b) => {
      const first = rank.get(a.path) ?? Infinity;
      const second = rank.get(b.path) ?? Infinity;
      return second < first || (first === second && b.lastSelected > a.lastSelected) ? b : a;
    });
    result.set(primary.path, {
      ...primary, machines, preferredPath: preferred.path,
      lookupFolders: machines.flatMap(projectFolders),
    });
  }
  return projects.flatMap((p) => result.get(p.path) ?? []);
}

function parts(path: string) {
  return displayPath(path).replaceAll("\\", "/").split("/").filter(Boolean);
}

export function relativeFolder(root: string, folder: string) {
  const from = parts(root);
  const to = parts(folder);
  if (/^[A-Za-z]:$/.test(from[0]) && from[0] !== to[0]) throw Error("Use folders on the same drive.");
  let common = 0;
  while (common < from.length && from[common] === to[common]) common++;
  return [...from.slice(common).map(() => ".."), ...to.slice(common)].join("/") || ".";
}

export function resolveFolder(root: string, relative: string) {
  const path = parts(root);
  const windows = /^[A-Za-z]:$/.test(path[0]);
  for (const part of relative.replaceAll("\\", "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (path.length <= Number(windows)) throw Error(`Cannot resolve ${relative} from ${displayPath(root)}.`);
      path.pop();
    } else path.push(part);
  }
  return windows ? path.join("\\") : qualify("/" + path.join("/"), serverOfPath(root));
}

/// Translate one edit against the original roots, including a change of primary.
export function projectFoldersOn(source: Project, target: Project, folders: string[]) {
  if (source.path === target.path) return folders;
  return folders.map((path) => resolveFolder(target.path, relativeFolder(source.path, path)));
}

export function sharedProject(project: MachineProject, strict = false): MachineProject {
  if (!project.machines) return project;
  const [first, ...others] = project.machines;
  const folders = new Set(first.folders ?? []);
  for (const other of others) {
    for (const path of other.folders ?? []) {
      try {
        folders.add(resolveFolder(first.path, relativeFolder(other.path, path)));
      } catch (error) {
        if (strict) throw error;
      }
    }
  }
  return { ...project, folders: [...folders] };
}

export function editName(project: Project, name: string, folder: string) {
  return name.trim() || basename(displayPath(folder)) || project.name;
}
