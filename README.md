# Carbon

Carbon is a macOS workspace for Claude Code, Codex, Grok Build, pi, and fx.
Run coding agents side by side in a native chat UI, give sessions separate Git
worktrees, and review files, diffs, pull requests, issues, and browser previews
without leaving the app.

[Download for macOS][download] · [Website][website] · [Docs][docs] · [Changelog][changelog] · [Releases][releases]

## See Carbon in action

Select a preview to open the full film.

<table>
<tr>
<td width="50%" valign="top">
<h3><a href="apps/web/public/evolution/films/product-video.mp4">Product Video ↗</a></h3>
<a href="apps/web/public/evolution/films/product-video.mp4"><img src="docs/readme/films/product-video.gif" alt="Animated preview of the Carbon workspace." width="100%" /></a>
<sub>Product &amp; site · 0:59</sub>
</td>
<td width="50%" valign="top">
<h3><a href="apps/web/public/evolution/films/website-update.mp4">Website Update ↗</a></h3>
<a href="apps/web/public/evolution/films/website-update.mp4"><img src="docs/readme/films/website-update.gif" alt="Animated preview of the Carbon website update." width="100%" /></a>
<sub>Product &amp; site · 0:49</sub>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h3><a href="apps/web/public/evolution/films/launch-november.mp4">Launch: November ↗</a></h3>
<a href="apps/web/public/evolution/films/launch-november.mp4"><img src="docs/readme/films/launch-november.gif" alt="Animated preview of Carbon’s November launch film." width="100%" /></a>
<sub>Launch · 0:45</sub>
</td>
<td width="50%" valign="top">
<h3><a href="apps/web/public/evolution/films/launch-crew-cut.mp4">Launch: Crew Cut ↗</a></h3>
<a href="apps/web/public/evolution/films/launch-crew-cut.mp4"><img src="docs/readme/films/launch-crew-cut.gif" alt="Animated preview of the Carbon Crew Cut." width="100%" /></a>
<sub>Launch · 1:05</sub>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h3><a href="apps/web/public/evolution/films/teaser-20.mp4">Teaser ↗</a></h3>
<a href="apps/web/public/evolution/films/teaser-20.mp4"><img src="docs/readme/films/teaser-20.gif" alt="Animated preview of the Carbon launch teaser." width="100%" /></a>
<sub>Launch · 0:20</sub>
</td>
<td width="50%" valign="top">
<h3><a href="apps/web/public/evolution/films/brand-film.mp4">Brand Film ↗</a></h3>
<a href="apps/web/public/evolution/films/brand-film.mp4"><img src="docs/readme/films/brand-film.gif" alt="Animated preview of the Carbon brand film." width="100%" /></a>
<sub>Brand · 0:30</sub>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h3><a href="apps/web/public/evolution/films/across-the-horizon.mp4">Across the Horizon ↗</a></h3>
<a href="apps/web/public/evolution/films/across-the-horizon.mp4"><img src="docs/readme/films/across-the-horizon.gif" alt="Animated preview of Across the Horizon." width="100%" /></a>
<sub>Brand · 0:30</sub>
</td>
<td width="50%" valign="top">
<h3><a href="apps/web/public/evolution/films/enough-to-smell-it.mp4">Enough to Smell It ↗</a></h3>
<a href="apps/web/public/evolution/films/enough-to-smell-it.mp4"><img src="docs/readme/films/enough-to-smell-it.gif" alt="Animated preview of Enough to Smell It." width="100%" /></a>
<sub>Brand · 0:48</sub>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h3><a href="apps/web/public/evolution/films/in-parallel.mp4">In Parallel ↗</a></h3>
<a href="apps/web/public/evolution/films/in-parallel.mp4"><img src="docs/readme/films/in-parallel.gif" alt="Animated preview of In Parallel." width="100%" /></a>
<sub>Brand · 0:48</sub>
</td>
<td width="50%" valign="top">
<h3><a href="apps/web/public/evolution/films/material-studies.mp4">Material Studies ↗</a></h3>
<a href="apps/web/public/evolution/films/material-studies.mp4"><img src="docs/readme/films/material-studies.gif" alt="Animated preview of Material Studies." width="100%" /></a>
<sub>Material · 0:20</sub>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h3><a href="apps/web/public/evolution/films/material-studies-2.mp4">Material Studies II ↗</a></h3>
<a href="apps/web/public/evolution/films/material-studies-2.mp4"><img src="docs/readme/films/material-studies-2.gif" alt="Animated preview of Material Studies II." width="100%" /></a>
<sub>Material · 0:20</sub>
</td>
<td width="50%" valign="top">
<h3><a href="apps/web/public/evolution/films/material-orbits.mp4">Material Orbits ↗</a></h3>
<a href="apps/web/public/evolution/films/material-orbits.mp4"><img src="docs/readme/films/material-orbits.gif" alt="Animated preview of Material Orbits." width="100%" /></a>
<sub>Material · 0:30</sub>
</td>
</tr>
</table>

## Try Carbon

1. [Download Carbon for macOS][download].
2. Install and sign in to at least one [supported agent CLI][agents]. Carbon uses
   the agent already installed on your machine.
3. Open a project in Carbon and start a session.

See the [installation guide][install] for setup, the [server guide][server] for
remote and headless use, and the [canvas guide][design] for Carbon’s canvas.
Report bugs or request features in [GitHub Issues][issues].

Carbon is based on [Dray](https://github.com/monorepo-labs/dray) by yogesharc,
used under the Apache License 2.0 (see [LICENSE](LICENSE)).

## Layout

| Path                | What                                                   |
| ------------------- | ------------------------------------------------------ |
| `apps/desktop`      | The Tauri app. React 19 + Vite frontend, Rust backend. |
| `apps/web`          | Marketing site. Next.js, deployed to Vercel.           |
| `apps/docs`         | Docs at carbonhq.sh/docs. Blume, deployed to Vercel.    |
| `apps/cli`          | The `carbon` CLI agents use to fan work out.             |
| `crates/carbon-proto` | Wire types shared by the CLI and the app.              |
| `apps/ios`          | SwiftUI client for Carbon servers. XcodeGen project.    |
| `apps/island`       | Native macOS companion, sharing parts of the iOS client. |

## Getting started

For desktop development on macOS, install Xcode Command Line Tools, a Rust
toolchain and cmake. Use the pnpm version in `package.json`; the docs app needs
Node 22.19 or newer. Install and sign in to the agent CLIs you want to run.

```bash
pnpm install --frozen-lockfile
pnpm app    # desktop app
pnpm web    # marketing site on :3000
pnpm docs   # docs site on :4321/docs
pnpm test   # frontend tests
```

Everything else runs from the package's own directory:

```bash
cd apps/desktop && pnpm tauri build
cd apps/desktop/src-tauri && cargo test
```

Run each line from the repository root. The desktop dev shim chooses a free
port and a separate data home for each worktree. `pnpm dev` inside
`apps/desktop` starts only Vite; it does not start the native app or server.
The embedded CEF browser needs the extra setup in
[browser.md](apps/desktop/docs/browser.md).

`cargo test` regenerates `apps/desktop/src/types/events.ts`. Always follow a
filtered run with a bare `cargo test`.

The [engineering docs](apps/desktop/docs/README.md) map subsystems and checks.
See the [docs app guide](apps/docs/README.md) for its build and rewrite setup,
and the [iOS guide](apps/ios/README.md) for native build and test commands.

## The `carbon` CLI

A standalone binary. It talks to Carbon's background server over a Unix
socket, normally `~/.carbon/carbon.sock`, so an agent in one session can
create, list and message others. The server keeps sessions running when the
Mac app closes. A release app installs the bundled CLI in `~/.local/bin`;
headless machines use the installer:

```bash
curl -fsSL https://carbonhq.sh/install.sh | sh
```

On Linux the same line makes the machine a Carbon server: [carbonhq.sh/docs/server](https://carbonhq.sh/docs/server).

Dev builds and explicit `CARBON_HOME` overrides use their own sockets.
Agents receive `CARBON_ENDPOINT` for their owning server. See
[server and transport](apps/desktop/docs/server-and-transport.md) before
starting another server on this machine.

## Releasing

**App:** tag `vX.Y.Z` (stable) or `vX.Y.Z-beta.N` (beta). The tag must match
`apps/desktop/src-tauri/tauri.conf.json`, and a stable release needs a
matching section in `apps/desktop/CHANGELOG.md`.

**CLI:** tag `cli-vX.Y.Z` (stable) or `cli-vX.Y.Z-beta.N` (beta), matching the
version in `apps/cli/Cargo.toml` exactly. Cut one beside every app release, beta
included, so a server can run the core that release expects.

## Credits

Full licence texts are in [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).

**Themes.** Four palettes are MIT ports, colours theirs and token names ours:
[Catppuccin](https://github.com/catppuccin/catppuccin),
[Cobalt2](https://github.com/wesbos/cobalt2-vscode) (Wes Bos, Roberto Achar),
[One Dark Pro](https://github.com/Binaryify/OneDark-Pro) (Binaryify) and
[gruvbox](https://github.com/morhetz/gruvbox) (Pavel Pertsev).

**Marks.** The [pi](https://pi.dev) mark is MIT, © Earendil Inc. &
Contributors. Claude's and OpenAI's are their owners' trademarks and only name
the agent a session runs on.

**Transcription.** Dictation runs locally on
[transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) (MIT).
Models are `handy-computer`'s GGUF conversions from Hugging Face, CC-BY-4.0
with their base models' terms. The dictation sounds are
[Handy](https://github.com/cjpais/Handy)'s marimba pair, by CJ Pais, MIT.
Handy's name and brand assets are not used here.

[download]: https://carbonhq.sh/download
[website]: https://carbonhq.sh/
[docs]: https://carbonhq.sh/docs
[changelog]: https://carbonhq.sh/changelog
[releases]: https://github.com/matthieu-pm/carbonhq/releases
[agents]: https://carbonhq.sh/docs/using-carbon/agents
[install]: https://carbonhq.sh/docs/get-started/install
[server]: https://carbonhq.sh/docs/server
[design]: https://carbonhq.sh/docs/using-carbon/canvases
[issues]: https://github.com/matthieu-pm/carbonhq/issues
