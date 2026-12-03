/// Spaces → Videos: recordings saved from chat into standalone video projects
/// on the server that recorded them, and the OpenMotion Studio that edits them.
import { invoke, type ServerId } from "@/lib/transport";
import type { SavedVideo, SpaceVideo, VideoEditorStatus, VideoExport } from "@/types/events";

export type VideoTarget = { id: string; server: ServerId };
export type LocatedVideo = SpaceVideo & { server: ServerId };

export const videoKey = (target: VideoTarget) => `${target.server}\n${target.id}`;

type VideoOpener = (target: VideoTarget, title: string) => void;
let opener: VideoOpener | null = null;
/// App's way into Spaces: the transcript asks, App brings Spaces up on it.
export function setVideoOpener(next: VideoOpener | null) { opener = next; }
export function openVideo(target: VideoTarget, title: string) { opener?.(target, title); }

let inTask: ((brief: string) => void) | null = null;
/// App's composer: the video tab's Ask agent hands it a brief to send.
export function setVideoTaskHandler(next: typeof inTask) { inTask = next; }
export function askAgentAboutVideo(brief: string) { inTask?.(brief); }

/// Saves a recording on the server that holds it. Safe to repeat: the same
/// recording answers the video it already made.
export async function saveRecording(sessionId: string, path: string, server: ServerId): Promise<SavedVideo & { server: ServerId }> {
  const saved = await invoke<SavedVideo>("save_recording_video", { sessionId, path }, server);
  return { ...saved, server };
}

export async function listVideos(server: ServerId): Promise<LocatedVideo[]> {
  const videos = await invoke<SpaceVideo[]>("list_space_videos", {}, server);
  return videos.map((video) => ({ ...video, server }));
}

export async function readVideo(target: VideoTarget): Promise<LocatedVideo> {
  return { ...(await invoke<SpaceVideo>("read_space_video", { id: target.id }, target.server)), server: target.server };
}

export const deleteVideo = (target: VideoTarget) => invoke<void>("delete_space_video", { id: target.id }, target.server);
export const editorStatus = (server: ServerId) => invoke<VideoEditorStatus>("video_editor_status", {}, server);
export const setUpEditor = (server: ServerId) => invoke<VideoEditorStatus>("setup_video_editor", {}, server);
export const exportVideo = (target: VideoTarget) => invoke<VideoExport>("export_space_video", { id: target.id }, target.server);
export const exportStatus = (target: VideoTarget, jobId: string) =>
  invoke<VideoExport>("video_export_status", { id: target.id, jobId }, target.server);
/// The commands an agent on the owning server edits this video's timeline with.
export const agentBrief = (target: VideoTarget) => invoke<string>("video_agent_brief", { id: target.id }, target.server);
export const listExports = (target: VideoTarget) => invoke<VideoExport[]>("list_video_exports", { id: target.id }, target.server);

/// The Studio for one video, on the `carbonstudio://` scheme the app answers
/// from the owning server. Each server and video is an origin of its own.
/// `embed=1&hostChrome=1` is OpenMotion's own host mode: inside a frame it
/// drops its product chrome and shows the editor alone.
export function studioUrl(target: VideoTarget): string {
  return `carbonstudio://${target.server}--${target.id}/?embed=1&hostChrome=1#project/${target.id}`;
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
