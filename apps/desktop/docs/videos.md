# Spaces videos

A recording saved from chat becomes a standalone project on the Carbon server that recorded it. The gallery and tab use the pair of server ID and video ID. Opening the card loads OpenMotion Studio directly.

## Storage

The server accepts a finished MP4 only from the recording directory for the supplied session in its own Carbon home. It hashes the file, stages a copy and manifest, checks the copy, then renames the staging directory into place. Identical bytes produce the same project ID on that server. Deleting the source session leaves the project intact.

Each project lives in `CARBON_HOME/videos/<id>/`. The directory holds `video.json`, the read-only `original.mp4`, the editable `studio/` workspace and `exports/<job-id>/`. The authenticated file route serves the original and finished exports. It excludes the editor workspace and daemon token.

## OpenMotion Studio

Carbon installs [OpenMotion 0.2.1 at its pinned revision](https://github.com/nexu-io/openmotion/tree/34df9b1aeae201c127ce2f7a1db3f42deed486aa) after the user chooses **Set up**. Setup needs Node.js 22.18 or later, installs the locked npm dependencies, builds Studio and fetches OpenMotion's checksum-verified render binaries. The installation lives under Carbon's configuration directory. Each video has its own loopback editor daemon and workspace. On first open Carbon seeds that workspace with one clip, a copy of the recording at its original dimensions and duration.

The desktop opens a sandboxed iframe on `carbonstudio://<server>--<video>/`. Its custom protocol sends authenticated requests to the owning server. The server forwards only the project, asset, history and timeline operations the embedded editor needs. The server token stays outside the frame. Studio and composition documents receive a same-origin content security policy. The frame has no Tauri capability. Cloud generators, account setup and filesystem import have no proxy route.

**Main track magnet starts on.** OpenMotion leaves it off, and with it off, trimming the start of a clip keeps the clip where it was, so the export opens on black. With it on, both a trim and Split then Delete move the clip to 0 and shorten the composition, measured in WebKit. `embed.html` writes `rippleEditEnabled: true` to the Studio's `hf-studio-ui-preferences` only where nothing is saved, so a reader who turns it off keeps it off; each video is its own origin, so each starts on once.

## Agent edits and exports

**Copy MCP config** supplies a stdio configuration for an agent on the owning server. The adapter exposes OpenMotion's project read, edit, list versions and restore version tools, scoped to this video. The agent reads the current revision, version and composition before editing. The open Studio checks the version file and delivers changes through its own conflict-aware file-change handler. **Version history** can restore the previous edit.

**Exports → Export MP4** renders the saved revision through OpenMotion. Carbon tracks the job ID and keeps the finished file under the project's exports directory. The job continues when the panel closes. On reopening, Carbon checks any outstanding jobs with the owning server. The original and the editable workspace remain available separately.

The storage and integration code lives in [videos](../src-tauri/src/videos/). The gallery and editor tab live in [Spaces](../src/components/spaces/).
