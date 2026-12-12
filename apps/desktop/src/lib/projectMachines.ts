import { basename } from "@/lib/format";
import { projectFolders } from "@/lib/projectFolders";
import { displayPath, LOCAL, qualify, serverOfPath } from "@/lib/transport";
import type { Project } from "@/types/events";

type Checkout = Project & { folderRoot?: string };
export type MachineProject = Checkout & {
  machines?: Checkout[];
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

export function lastSelected(list: Project[]): Project | null {
  return list.reduce<Project | null>(
    (best, p) => (!best || p.lastSelected > best.lastSelected ? p : best),
    null,
  );
}

// Preserve the base of relative paths when a sibling becomes primary. Otherwise
// differently named checkouts appear as two new siblings on the next edit.
export function rootsAfterSave(roots: Record<string, string>, saved: { member: Checkout; path: string }[]) {
  const next = { ...roots };
  for (const { member, path } of saved) {
    delete next[member.path];
    const root = member.folderRoot ?? member.path;
    if (path !== root) next[path] = root;
  }
  return next;
}

// The grouped record is for navigation only. Its lookup roots span servers and
// must never be sent as one project's source folders.
export function groupProjects(
  projects: Project[], recent: string[] = [], roots: Record<string, string> = {},
): MachineProject[] {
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
    }).map((member) => {
      const root = roots[member.path];
      return root && member.folders?.includes(root) ? { ...member, folderRoot: root } : member;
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
export function projectFoldersOn(source: MachineProject, target: Checkout, folders: string[]) {
  if (source.path === target.path && !source.machines) return folders;
  const foreign = folders.find((path) => serverOfPath(path) !== serverOfPath(source.path));
  if (foreign) throw Error(`Remove or replace ${displayPath(foreign)}. Its relative path cannot be shared across machines.`);
  if (source.path === target.path) return folders;
  const [from, to] = source.folderRoot && target.folderRoot
    ? [source.folderRoot, target.folderRoot]
    : [source.path, target.path];
  return folders.map((path) => resolveFolder(to, relativeFolder(from, path)));
}

export function sharedProject(project: MachineProject): MachineProject {
  if (!project.machines) return project;
  const [first, ...others] = project.machines;
  const folders = new Set(first.folders ?? []);
  for (const other of others) {
    for (const path of other.folders ?? []) {
      try {
        const [mapped] = projectFoldersOn(other, first, [path]);
        const [original] = projectFoldersOn(first, other, [mapped]);
        folders.add(original === path && mapped !== first.path ? mapped : path);
      } catch {
        // Keep a foreign path visible so the editor can remove it explicitly.
        folders.add(path);
      }
    }
  }
  return { ...project, folders: [...folders] };
}

export function editName(project: Project, name: string, folder: string) {
  return name.trim() || basename(displayPath(folder)) || project.name;
}
