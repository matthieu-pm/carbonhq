import type { ProjectEdit } from "@/components/sidebar/EditProjectDialog";
import { projectFolders } from "./projectFolders";
import { editName, machinesOf, sharedProject, projectFoldersOn, type MachineProject } from "./projectMachines";
import { serverConnected, serverName } from "./servers";
import { invoke, serverOfPath } from "./transport";
import type { Project } from "@/types/events";

export async function saveProjectMachines(project: MachineProject, edit: ProjectEdit) {
  sharedProject(project, true);
  const members = machinesOf(project);
  const name = editName(project, edit.name, edit.folders[0]);
  const changes = members.map((member) => {
    const server = serverOfPath(member.path);
    if (!serverConnected(server)) throw Error(`Connect ${serverName(server)} before saving this project.`);
    const folders = projectFoldersOn(project, member, edit.folders);
    return { member, server, folders };
  });
  const saved: { member: Project; server: string; list: Project[]; path: string }[] = [];
  for (const { member, server, folders } of changes) {
    try {
      const list = await invoke<Project[]>("update_project", { ...edit, path: member.path, folders, name }, server);
      const matches = list.filter((p) => p.name === name && p.space === member.space);
      const updated = list.find((p) => p.path === folders[0])
        ?? list.find((p) => p.folders?.includes(member.path))
        ?? (matches.length === 1 ? matches[0] : undefined);
      if (!updated) throw Error("The updated folder was not returned.");
      saved.push({ member, list, server, path: updated.path });
    } catch (e) {
      // Each server commits independently. Restore earlier saves if a later
      // server refuses a folder, leaving the edit open for a retry.
      const failed: string[] = [];
      for (const previous of saved) {
        const old = previous.member;
        try {
          await invoke("update_project", {
            path: previous.path, name: old.name, folders: projectFolders(old),
            icon: old.icon, color: old.color, replaceAppearance: edit.replaceAppearance,
          }, previous.server);
        } catch { failed.push(serverName(previous.server)); }
      }
      const warning = failed.length ? ` Could not restore ${failed.join(", ")}. Check those machines before retrying.` : "";
      throw Error(`${serverName(server)}: ${String(e)}${warning}`);
    }
  }
  return saved;
}

export async function linkProjectMachine(project: MachineProject, server: string, attach: () => Promise<Project[]>) {
  const shared = sharedProject(project, true);
  const before = await invoke<Project[]>("list_projects", {}, server);
  if (before.some((p) => p.space === project.space && p.name === project.name)) {
    throw Error(`${project.name} is already attached on ${serverName(server)}.`);
  }
  const list = await attach();
  const added = list.filter((p) => !before.some((old) => old.path === p.path));
  const latest = list.reduce<Project | undefined>((a, b) => !a || b.lastSelected > a.lastSelected ? b : a, undefined);
  if (added.length !== 1 || latest !== added[0] || serverOfPath(latest.path) !== server) {
    throw Error("Choose a folder that isn’t already attached to another project.");
  }
  const path = latest.path;
  try {
    const folders = projectFoldersOn(project, latest, projectFolders(shared));
    const updated = await invoke<Project[]>("update_project", {
      path, folders, name: project.name, icon: project.icon, color: project.color, replaceAppearance: true,
    }, server);
    if (!project.space) return updated;
    return await invoke<Project[]>("set_project_space", { path, space: project.space }, server);
  } catch (error) {
    try {
      await invoke("remove_project", { path }, server);
    } catch {
      throw Error(`${String(error)} Check the attachment on ${serverName(server)} before retrying.`);
    }
    throw error;
  }
}
