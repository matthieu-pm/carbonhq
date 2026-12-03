# Spaces → Videos

A browser recording saved from chat becomes a video of its own on the server that recorded it, edited in [OpenMotion](https://github.com/nexu-io/openmotion) Studio inside a Spaces tab (CBN-203). Code: [videos/](../src-tauri/src/videos/), [lib/videos.ts](../src/lib/videos.ts), [VideosGallery](../src/components/spaces/VideosGallery.tsx), [VideoTabBody](../src/components/spaces/VideoTabBody.tsx), Save to Spaces in [VideoPlayer](../src/components/chat/VideoPlayer.tsx).

## Storage

`CARBON_HOME/videos/<id>/` on the owning server: `video.json`, `original.mp4` (mode `0444`), `studio/` (OpenMotion's workspace, made on first open) and `exports/<job>/<title>.mp4`.

- **The id comes from the bytes**: a UUID built from the original's SHA-256. A retried save, a lost reply, or the same file saved from two places answers the video already there (`created: false`). OpenMotion wants a lowercase hyphenated UUID for a project id, and gets this one.
- **A save is staged and renamed.** `videos/.staging-<uuid>/` holds the copy, its re-hash and the manifest until one `rename`. A directory without a readable manifest is never listed, so a failed save draws no card.
- **Only a session's own recordings qualify**: the canonical path's parent must be `browser{,-dev}/recordings/<session>/` under the home or `~/.carbon`, which is where the desktop's Chromium writes whatever the home is. Never a session path as the permanent source: deleting the session deletes the recording and leaves the copy.
- **`/file` serves a video's original and exports alone** (`videos::servable`). The workspace holds `.editor-runtime/runtime.json`, which is the daemon's token.

## The editor

OpenMotion's HEAD is a cloud service (Postgres, Redis, S3). **v0.2.1, commit `34df9b1a`, is the last local, file-backed release**, and is what Carbon pins. Its Studio is Hyperframes Studio 0.9.7 with OpenDesign's host around it. Nothing here forks it.

- **Setup is one explicit step per server**, because it downloads ~1GB: `git fetch` of the pinned commit (the commit id pins content; GitHub archive bytes are not promised stable), `npm ci`, `npm run build:studio`, then OpenMotion's own fetcher for its pinned FFmpeg, FFprobe and Chrome, each checked against the SHA-256 in its `runtime-lock.json`. Carbon writes OpenMotion's `.npm-install.json` to point that fetcher at `openmotion/<rev>/native`. Built in `src.partial` and renamed; `ready` holds the commit. Lives under `store::config_dir()`, so dev worktrees share one install. Needs Node 22.18+ (`binpath::resolve_acp_agent("node")`).
- **One OpenMotion workspace per video**, `MOTION_DATA_DIR=videos/<id>/studio`. OpenMotion edits one active project per workspace, and a workspace per video makes that a non-issue and makes delete one `rm`. Seeded with a `projects.json` naming one project and an `index.html` holding the clip (a copy of the original) as one `<video class="clip">` at the recording's size. `.carbon-seeded.html` keeps the seed: OpenMotion stamps `data-hf-id`s into the file on first load, so "edited" compares with those stripped.
- **The daemon is OpenMotion's own** (`editor-runtime.ts`'s `ensureEditor`), started by `carbon-launch.mjs`, one of the two files Carbon adds to the checkout (`write_adapters`, refreshed whenever this build's copy differs, so an older install gets new ones). It answers `{endpoint, token}`, loopback only. Carbon drives its private API: `/editor-api/preview` to open the project, `/editor-api/tools/call` for OpenMotion's project tools (export goes through `openmotion_request_export` / `openmotion_get_export`), `/editor-api/shutdown` on delete and after 30 idle minutes. Telemetry is off through the variables OpenMotion honours (`OPENMOTION_TELEMETRY=0`, `DO_NOT_TRACK=1`).
- **`?embed=1&hostChrome=1` is OpenMotion's host mode.** Inside a frame it drops the campaign banner, Pricing, the studio switcher and the project list, leaving the editor.

## Reaching the Studio

The webview loads `carbonstudio://<server>--<video>/?embed=1&hostChrome=1#project/<video>`. The desktop answers the scheme (`servers::studio_request`) by forwarding to the owning server's `/studio/<video>/…` route with the token in a header; the server (`videos::studio::serve_route`) checks the token, starts the daemon if needed, rewrites `Host` and, for writes, `Origin` to the daemon's own loopback origin (OpenMotion refuses writes from any other), and streams the reply.

- **One path for local and remote.** A remote recording is never assumed to have a desktop path; the Studio, the clip and the render all stay on its server.
- **Each server and video is its own origin**, never the app's: no Tauri command (the capability names the main window's own origin alone), no app storage, no parent DOM. The frame is also `sandbox`ed without popups or top navigation.
- **The route refuses what a Studio page never needs** (`REFUSED`): the private API, account and MCP connection setup, its local browser and its telemetry. The page's own tool bridge, `/motion-api/phase1/call`, carries files, assets, captions and comments, so it stays open and is filtered per call (`bridge_call_allowed`): importing from any path on the server and `manage_project`'s `reveal` are refused. Refusing the whole bridge was tried first and broke the editor. HTML answers carry a CSP limiting the page to its own origin, so nothing in it can send a recording elsewhere; its one casualty is OpenMotion's GitHub star count.
- **OpenMotion takes only `http(s):` for an absolute URL** (`resolveMediaPreviewUrl`), so a clip at `carbonstudio://<host>/api/…` comes back joined under the preview path, `…/preview/carbonstudio%3A//<host>/api/…`, and its thumbnail and probe range reads 404. `unnest_studio_path` maps that back, for the page's own origin alone. The `<video>` element itself never needed it.
- **A custom scheme's answer is buffered whole**, so SSE cannot cross it, and without it the Studio never hears of an edit made outside it (an agent's). So the route adds one inline script to the index page ([page.rs](../src-tauri/src/videos/page.rs)): it replaces `EventSource` with long polls of `/__carbon/events`, which the server answers from a stream it holds open to the daemon, one per page stream, buffered until acknowledged by `cursor` and dropped after 90s unpolled. The Studio's own listeners run unchanged: an agent's write reached the open timeline in about a second, measured in the app and in WebKit, and its render progress streams too. A stream request that still arrives is told `204` by `studio_request`, which stops an `EventSource` reconnecting. The index is always read whole and marked `no-store`, since a cached copy would be one without the script. Redirects are passed to the page, never followed in Rust, or its relative URLs resolve against the wrong place.

## Agent edits

Optional. **Ask agent** in a video's tab puts a brief in the composer (`video_agent_brief`): the commands that read and write the timeline through `carbon-tool.mjs`, Carbon's second adapter, which calls OpenMotion's own project tools (`get_project`, `read_file`, `write_files`, `inspect_project`, nothing else) through the video's daemon. A write names the revision it read, so a stale one is refused, and it lands in the Studio's Version history as an external change that Undo reverts. Measured: an agent asked to trim the first 0.5s wrote `data-media-start="0.5"` with both durations shortened, the reopened Studio drew it, and Undo put the file back. The brief's paths are the owning server's, so the session it is sent in must run there. No transcription, no cloud call and no AI account are needed for any of it.

## What OpenMotion decides

- **Whether trimming a start closes the gap is OpenMotion's "Main track magnet"** (`rippleEditEnabled`), off by default. Off, Trim left with the playhead at 2s gives `data-start="2" data-media-start="2"` and the export opens on two seconds of black; on, both Trim left and Split then Delete move the clip to 0 and shorten the composition. The same page script turns it on the first time a video's Studio opens (the preference is `localStorage` `hf-studio-ui-preferences`, one per video since each video is its own origin), and only where nothing is saved yet, so a reader who turns it off keeps it off.
- **Studio's own Export button** renders into the workspace's `exports/` and offers a download the frame cannot save. Carbon's **Export MP4** (the panel beside the Studio) is the path that keeps a file.
- **Carbon's CEF has no H.264 decoder**, so the Studio in the session browser shows a black preview. The app's WebKit and the renderer's Chrome for Testing both decode it.

## Not done

- Ask agent does not pick a session on the owning server; it fills whichever composer is open.
- No rename or Trash; delete is immediate after a confirmation.
- **No Linux server, and no Intel Mac.** OpenMotion 0.2.1's `runtime-lock.json` pins FFmpeg, FFprobe and Chrome for `darwin-arm64` and `win32-x64` alone, and asserts at start where it has none, so setup refuses those machines right after the fetch, before `npm ci` (`pinned_here`). The way in is to skip its fetcher there and hand it system `ffmpeg`/`ffprobe` and Carbon's own headless Chromium through `HYPERFRAMES_*_PATH`; its daemon launcher is portable Perl.
