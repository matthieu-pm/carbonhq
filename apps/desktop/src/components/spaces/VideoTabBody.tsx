import { useCallback, useEffect, useRef, useState } from "react";
import { Bot, Clapperboard, Download, FolderOpen, Loader2, RotateCw, Trash2 } from "lucide-react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import VideoPlayer from "@/components/chat/VideoPlayer";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { fileSrc, listen, LOCAL, qualify } from "@/lib/transport";
import type { TabVideo } from "@/lib/spaceTabs";
import {
  agentBrief,
  askAgentAboutVideo,
  deleteVideo,
  editorStatus,
  exportStatus,
  exportVideo,
  formatDuration,
  listExports,
  readVideo,
  setUpEditor,
  studioUrl,
  type LocatedVideo,
} from "@/lib/videos";
import type { VideoEditorStatus, VideoExport } from "@/types/events";

const inApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/// One video's tab: OpenMotion Studio over the saved timeline, which opens on
/// the original as a single clip the first time. The Studio is a frame on its
/// own origin, served by the server that owns the video; Carbon draws only the
/// row above it.
export default function VideoTabBody({ video: target, onTitle, onClosed }: {
  video: TabVideo;
  onTitle: (title: string) => void;
  onClosed: () => void;
}) {
  const [video, setVideo] = useState<LocatedVideo | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [status, setStatus] = useState<VideoEditorStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [frame, setFrame] = useState(0);
  const [exportsOpen, setExportsOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [briefError, setBriefError] = useState<string | null>(null);
  const [briefing, setBriefing] = useState(false);
  const askAgent = () => {
    setBriefError(null);
    setBriefing(true);
    agentBrief(target)
      .then(askAgentAboutVideo, (reason) => setBriefError(String(reason)))
      .finally(() => setBriefing(false));
  };
  const onTitleRef = useRef(onTitle);
  onTitleRef.current = onTitle;

  // Read again whenever the server's videos change, so a video deleted from
  // another tab or window takes its Studio down rather than leaving the frame
  // polling a workspace that is gone.
  useEffect(() => {
    let stopped = false;
    const read = () => readVideo(target).then((read) => {
      if (stopped) return;
      setVideo(read);
      onTitleRef.current(read.title);
    }, (reason) => !stopped && setReadError(String(reason)));
    void read();
    const off = listen("videos_changed", ({ server }) => { if (server === target.server) void read(); });
    return () => { stopped = true; void off.then((fn) => fn()); };
  }, [target]);

  const refreshStatus = useCallback(() => {
    editorStatus(target.server).then(setStatus, (reason) => setStatusError(String(reason)));
  }, [target.server]);
  useEffect(() => {
    refreshStatus();
    const off = listen<VideoEditorStatus>("video_editor_setup", ({ payload, server }) => {
      if (server === target.server) setStatus(payload);
    });
    return () => void off.then((fn) => fn());
  }, [refreshStatus, target.server]);

  if (readError) {
    return <div className="spaces-empty"><Clapperboard className="size-8 text-muted-foreground/60" /><h3>This video is not available</h3><p>{readError}</p>
      <Button variant="outline" size="sm" onClick={onClosed}>Back to Videos</Button></div>;
  }
  if (!video) return <div role="status" className="spaces-empty"><Loader2 className="size-5 animate-spin" /></div>;

  const ready = status?.state === "ready";
  return <div className="spaces-document">
    <div className="spaces-document-tools">
      <div className="spaces-document-crumb"><Clapperboard /><span>{video.title}</span></div>
      <span className="ml-2 text-xs tabular-nums text-muted-foreground">{formatDuration(video.durationMs)} · {video.width}×{video.height}</span>
      <div className="spaces-document-meta">
        {ready && <Button variant="ghost" size="sm" onClick={() => setFrame((n) => n + 1)} aria-label="Reload the editor"><RotateCw />Reload</Button>}
        {ready && <Button variant="ghost" size="sm" disabled={briefing} onClick={askAgent}>{briefing ? <Loader2 className="animate-spin" /> : <Bot />}Ask agent</Button>}
        <Button variant="ghost" size="sm" onClick={() => setExportsOpen((open) => !open)} aria-pressed={exportsOpen}><Download />Exports</Button>
        <Button variant="ghost" size="icon-sm" onClick={() => setDeleting(true)} aria-label="Delete video"><Trash2 /></Button>
      </div>
    </div>
    {briefError && <div role="alert" className="spaces-error mt-3">{briefError}<button onClick={() => setBriefError(null)}>Dismiss</button></div>}
    <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!inApp ? <Notice title="Editing runs in the Carbon app" body="Open this video in the desktop app to edit it." />
          : statusError ? <Notice title="Could not reach the video editor" body={statusError}>
              <Button size="sm" onClick={() => { setStatusError(null); refreshStatus(); }}>Try again</Button></Notice>
          : !status ? <div role="status" className="spaces-empty"><Loader2 className="size-5 animate-spin" /></div>
          : ready ? <iframe
              key={frame}
              title={`Edit ${video.title}`}
              src={studioUrl(target)}
              // Its own origin keeps it from Carbon's page and every Tauri
              // command; the sandbox also keeps it from navigating the app
              // or opening windows.
              sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads"
              allow="fullscreen; clipboard-read; clipboard-write"
              className="min-h-0 flex-1 border-0 bg-background"
            />
          : <Setup status={status} server={target.server} onStatus={setStatus} />}
      </div>
      {exportsOpen && <Exports video={video} />}
    </div>
    <AlertDialog open={deleting} onOpenChange={setDeleting}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this video?</AlertDialogTitle>
          <AlertDialogDescription>
            Deletes <span className="font-medium text-foreground">{video.title}</span>, its edits and its exports from Spaces. The chat it came from is not changed.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction destructive onClick={() => void deleteVideo(target).then(onClosed, (reason) => setReadError(String(reason)))}>Delete video</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}

function Notice({ title, body, children }: { title: string; body: string; children?: React.ReactNode }) {
  return <div className="spaces-empty"><Clapperboard className="size-8 text-muted-foreground/60" /><h3>{title}</h3><p className="whitespace-pre-wrap">{body}</p>{children}</div>;
}

/// The one-time install on the owning server. It downloads, so the reader
/// starts it; nothing installs on its own.
function Setup({ status, server, onStatus }: { status: VideoEditorStatus; server: string; onStatus: (s: VideoEditorStatus) => void }) {
  const [error, setError] = useState<string | null>(null);
  const start = () => {
    setError(null);
    setUpEditor(server).then(onStatus, (reason) => setError(String(reason)));
  };
  const where = server === LOCAL ? "this Mac" : "the server that owns this video";
  if (status.state === "installing") {
    return <div role="status" className="spaces-empty"><Loader2 className="size-5 animate-spin" /><h3>Setting up the video editor</h3>
      <p>{status.stage ?? "Working"}… This happens once on {where}.</p></div>;
  }
  return <div className="spaces-empty"><Clapperboard className="size-8 text-muted-foreground/60" />
    <h3>{status.state === "failed" ? "Setup did not finish" : "Set up the video editor"}</h3>
    {status.state === "failed"
      ? <p className="max-w-lg whitespace-pre-wrap text-left font-mono text-[11px]">{status.error}</p>
      : <p>Videos open in OpenMotion Studio {status.version}, which runs on {where}. Setup downloads it, its dependencies, and the FFmpeg and Chrome it renders with, about 1 GB. Your recordings stay on {where}.</p>}
    {error && <p className="text-destructive">{error}</p>}
    <Button size="sm" onClick={start}>{status.state === "failed" ? "Try again" : "Set up"}</Button>
  </div>;
}

/// Renders the saved timeline with OpenMotion's renderer into a new file
/// beside the video, and lists what was rendered before.
function Exports({ video }: { video: LocatedVideo }) {
  const target = { id: video.id, server: video.server };
  const [done, setDone] = useState<VideoExport[]>([]);
  const [running, setRunning] = useState<VideoExport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    listExports(target).then(setDone, (reason) => setError(String(reason)));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video.id, video.server]);
  useEffect(load, [load]);

  useEffect(() => {
    if (!running || running.state === "completed" || running.state === "failed" || running.state === "cancelled") return;
    const timer = window.setTimeout(() => {
      exportStatus(target, running.jobId).then((next) => {
        setRunning(next);
        if (next.state === "completed") load();
        if (next.state === "failed") setError(next.error ?? "The export failed.");
      }, (reason) => { setError(String(reason)); setRunning(null); });
    }, 1500);
    return () => window.clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, load]);

  const busy = running !== null && !["completed", "failed", "cancelled"].includes(running.state);
  const start = () => {
    setError(null);
    exportVideo(target).then(setRunning, (reason) => setError(String(reason)));
  };
  return <aside className="flex w-80 shrink-0 flex-col gap-3 overflow-auto border-l border-hairline p-4">
    <Button size="sm" disabled={busy} onClick={start}>
      {busy ? <Loader2 className="animate-spin" /> : <Download />}{busy ? `Exporting… ${running?.stage ?? ""}` : "Export MP4"}
    </Button>
    <p className="text-xs text-muted-foreground">Renders the saved timeline to a new MP4. The original recording is never changed.</p>
    {error && <p role="alert" className="text-xs whitespace-pre-wrap text-destructive">{error}</p>}
    {done.map((item) => item.path && <div key={item.jobId} className="min-w-0">
      <VideoPlayer src={fileSrc(qualify(item.path, video.server))} />
      <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
        <span className="truncate">{item.path.split("/").pop()}</span>
        {video.server === LOCAL && inApp && <Button variant="ghost" size="icon-xs" className="ml-auto" aria-label="Show in Finder" onClick={() => void revealItemInDir(item.path!)}><FolderOpen /></Button>}
      </div>
    </div>)}
  </aside>;
}
