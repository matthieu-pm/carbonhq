# canvas-demo.js

Carbon's real design-workspace hero demo (`CanvasPreview windowOnly`, the onboarding.canvas window), bundled from
`~/projects/carbonhq/apps/web/src/app/design-workspace/opus-b/canvas/CanvasPreview.tsx` (Apache-2.0) with React 19
and lucide-react, so its scripted tour and every click work as on carbonhq.sh/design-workspace.

Styling comes from `demos/dev.css` (the live site's stylesheets). Mounted by `<dev-demo mount="vendor/canvas-demo.js">`.

Rebuild after `git pull` in the repo: in a scratch folder with `react react-dom lucide-react esbuild` installed, bundle
an entry that exports `mount(el)` → `createRoot(el).render(<CanvasPreview windowOnly />)`, with aliases
`@` → `apps/web/src` and `next/link` → a plain `<a>` stub, `jsx: automatic`, `format: esm`.
