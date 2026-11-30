import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Clapperboard, Loader2, MessageSquare } from "lucide-react";
import { useHotkey } from "@/hooks/useHotkey";
import { useServers } from "@/lib/servers";
import { fileSrc, listen, LOCAL, qualify } from "@/lib/transport";
import { formatDuration, listVideos, type LocatedVideo, type VideoTarget } from "@/lib/videos";

/// Spaces → Videos: every recording saved from chat, on every server that is
/// connected. A card opens the video straight into its editor.
export default function VideosGallery({ active, query, onOpen }: {
  active: boolean;
  query: string;
  onOpen: (target: VideoTarget, title: string) => void;
}) {
  const servers = useServers();
  const owners = useMemo(() => [LOCAL, ...servers.filter((s) => s.status === "connected").map((s) => s.id)], [servers]);
  const [videos, setVideos] = useState<LocatedVideo[]>([]);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState("");
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const seq = ++generation.current;
    const results = await Promise.allSettled(owners.map(listVideos));
    if (seq !== generation.current) return;
    setVideos(results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])).sort((a, b) => b.created.localeCompare(a.created)));
    setReadError(results.flatMap((r, i) => (r.status === "rejected" ? [`${owners[i]}: ${String(r.reason)}`] : [])).join(" · "));
    setLoading(false);
  }, [owners]);

  useEffect(() => {
    if (!active) return;
    let timer: number;
    let stopped = false;
    const reload = () => {
      if (stopped) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void refresh(), 150);
    };
    const listeners = ["videos_changed", "live_state"].map((event) => listen(event, reload));
    void refresh();
    return () => {
      stopped = true;
      generation.current++;
      window.clearTimeout(timer);
      listeners.forEach((off) => void off.then((fn) => fn()));
    };
  }, [active, refresh]);
  useHotkey("panel.refresh", () => void refresh(), { enabled: active, page: true });

  const words = query.trim().toLowerCase().split(/\s+/);
  const listed = videos.filter((v) => owners.includes(v.server) && words.every((w) => `${v.title} ${v.sourceTitle} ${v.recording}`.toLowerCase().includes(w)));

  return <>
    <header className="spaces-header">
      <h2 className="text-xl font-semibold tracking-tight">Videos</h2>
    </header>
    {readError && <div role="alert" className="spaces-error">{readError}<button onClick={() => void refresh()}>Retry</button></div>}
    {loading ? <div role="status" className="spaces-empty"><Loader2 className="size-5 animate-spin" /><p>Loading videos…</p></div>
      : listed.length === 0 && readError ? null : listed.length === 0 ? <div className="spaces-empty"><Clapperboard className="size-8 text-muted-foreground/60" />
          <h3>{query ? "No matching videos" : "No videos yet"}</h3>
          <p>{query ? "Try a video name or session title." : "When an agent records the browser, choose Save to Spaces under the recording in chat."}</p></div>
      : <div className="spaces-images-grid">
        {listed.map((video) => <VideoCard key={`${video.server}:${video.id}`} video={video} onOpen={() => onOpen({ id: video.id, server: video.server }, video.title)} />)}
      </div>}
  </>;
}

function VideoCard({ video, onOpen }: { video: LocatedVideo; onOpen: () => void }) {
  return <article className="min-w-0">
    <button type="button" className="group block w-full text-left" onClick={onOpen} aria-label={`Edit ${video.title}`}>
      <span className="relative block aspect-video w-full overflow-hidden rounded-lg border border-border bg-muted">
        {/* `#t` paints the first frame; `metadata` alone paints nothing. */}
        <video src={`${fileSrc(qualify(video.original, video.server), true)}#t=0.001`} preload="metadata" muted playsInline
          className="size-full object-cover transition-opacity group-hover:opacity-90" />
        <span className="absolute right-1.5 bottom-1.5 rounded-md bg-black/60 px-1.5 py-0.5 text-[11px] tabular-nums text-white">{formatDuration(video.durationMs)}</span>
      </span>
      <span className="mt-2 block truncate text-ui font-medium" title={video.title}>{video.title}</span>
    </button>
    <span className="mt-1 flex max-w-full items-center gap-1.5 text-xs text-muted-foreground">
      <MessageSquare className="size-3 shrink-0" />
      <span className="truncate">{video.sourceTitle || "Browser recording"}</span>
      {video.edited && <span className="shrink-0">· Edited</span>}
    </span>
  </article>;
}
